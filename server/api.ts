import express, { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db, archiveSaveVersion, stampSaveVersion } from './db.js';
import {
  createSignedToken,
  verifySignedToken,
  createMediaPreviewToken,
  verifyMediaPreviewToken,
  verifyArchivePin,
  verifyViewerPin,
  verifyOwnerRecoveryKey,
  findArchiveAndVerifyKey
} from './auth.js';
import {
  Archive,
  Section,
  TimelineEvent,
  Member,
  MemberMessage,
  MediaItem,
  Album,
  WallPost,
  ArchiveSettings
} from '../src/types/index.js';
import { sanitizeSlug, validateSlug } from '../src/lib/tenant.js';
import { evaluatePin } from '../src/lib/security.js';
import { PLATFORM_CONFIG } from '../src/config/platform.js';

import { R2_LIMITS, createObjectKey, createDownloadUrl, createUploadUrl, checkStorageConnection, inspectObject, deleteObject, isR2Configured, publicObjectUrl, validateUpload, verifyObject, getArchiveStorageUsage, objectExists } from './r2.js';
import { mediaCdnStatus, publicMediaCdnUrl, rewritePublicMediaUrls } from './mediaCdn.js';
import { photoQuotaError } from './photoPolicy.js';

export const apiRouter = express.Router();
// Media bytes never belong in JSON. Keeping this limit small prevents stale or
// abusive clients from consuming Render bandwidth and memory with base64 files.
apiRouter.use(express.json({ limit: '2mb' }));

// Safe diagnostic for deployment configuration. It verifies credentials and
// bucket reachability only; it never returns keys, object names, or data.
apiRouter.get('/storage-status', async (_req: Request, res: Response) => {
  const result = await checkStorageConnection();
  return res.status(result.connected ? 200 : 503).json({
    storage: result,
    mediaCdn: mediaCdnStatus()
  });
});

const archiveMutationTails = new Map<string, Promise<void>>();

async function acquireArchiveMutationLock(archiveId: string, res: Response) {
  const previous = archiveMutationTails.get(archiveId) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.catch(() => undefined).then(() => gate);
  archiveMutationTails.set(archiveId, tail);
  await previous.catch(() => undefined);
  res.once('finish', () => {
    release();
    void tail.finally(() => {
      if (archiveMutationTails.get(archiveId) === tail) archiveMutationTails.delete(archiveId);
    });
  });
}

function hasPlatformAdminAccess(req: Request) {
  const adminKey = process.env.PLATFORM_ADMIN_KEY;
  return Boolean(adminKey && req.header('x-platform-admin-key') === adminKey);
}

async function limitRecoveryAttempts(req: Request, res: Response, next: NextFunction) {
  // Atomic durable counting: simultaneous attempts across instances serialize
  // through the row CAS, and an unreadable/unwritable counter fails closed
  // instead of silently allowing uncounted recovery tries.
  const key = `recovery:${req.ip || req.socket.remoteAddress || 'unknown'}`;
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  let entry: { attempts: number; firstAttemptAt: number; lockedUntil?: number } | null;
  try {
    entry = await db.mutateRateLimit(key, (current) => {
      const base = !current || now - current.firstAttemptAt >= windowMs
        ? { attempts: 0, firstAttemptAt: now }
        : { ...current };
      base.attempts += 1;
      return base;
    });
  } catch (error) {
    console.error('Recovery attempt state could not be verified; refusing uncounted attempt.', error);
    return res.status(503).json({ error: 'Recovery attempts could not be verified. Please try again.' });
  }
  if (entry && entry.attempts > 5) {
    res.setHeader('Retry-After', Math.ceil((entry.firstAttemptAt + windowMs - now) / 1000));
    return res.status(429).json({ error: 'Too many recovery attempts. Wait 15 minutes before trying again.' });
  }
  res.once('finish', () => {
    // A verified recovery clears the counter; a failed clear leaves a stale
    // counter that expires with its window, so it is logged, not blocking.
    if (res.statusCode < 400) {
      const clearAt = Date.now();
      void db.mutateRateLimit(key, (entry) => (entry?.lockedUntil && clearAt < entry.lockedUntil) ? entry : null)
        .catch((error) => console.error('Recovery attempt counter clear failed.', error));
    }
  });
  next();
}

// Load durable state once. Mutations persist only the affected archive; the
// previous full-platform rewrite made every edit progressively slower.
apiRouter.use(async (req, res, next) => {
  try {
    try {
      await db.ensureLoaded();
    } catch (loadError) {
      // Durable state could not be loaded at all: fail closed with an honest
      // 503 instead of a bare 500 or silently serving non-durable writes.
      console.error('Durable state load failed for this request:', loadError);
      return res.status(503).json({ error: 'Archive storage is temporarily unavailable. Please retry.' });
    }
    const directArchiveMatch = req.path.match(/^\/(?:admin\/)?archives\/([^/]+)/);
    let archiveToLoad = directArchiveMatch?.[1] && !['auth', 'by-slug', 'by-workspace'].includes(directArchiveMatch[1])
      ? directArchiveMatch[1]
      : undefined;
    // Another serverless instance may have created this archive since we started.
    // The throttled index refresh can skip a just-created archive inside its
    // window; a targeted single-row fetch closes that gap so a real archive
    // never 404s for being unknown to this instance.
    if (archiveToLoad && !db.findById(archiveToLoad)) {
      await db.refreshIndexIfMissing();
      if (!db.findById(archiveToLoad)) await db.loadTenantIfExistsRemotely(archiveToLoad);
    }
    const slugMatch = req.path.match(/^\/archives\/(?:by-slug|by-workspace)\/([^/]+)/);
    if (!archiveToLoad && slugMatch?.[1]) {
      const slugValue = decodeURIComponent(slugMatch[1]);
      if (!db.findBySlug(slugValue)) await db.refreshIndexIfMissing();
      // Slug lookups need the compact index row itself; force it past the
      // throttle on a miss so a just-created slug resolves immediately.
      if (!db.findBySlug(slugValue)) await db.refreshIndexIfMissing(5000, true);
      archiveToLoad = db.findBySlug(slugValue)?.id;
    }
    if (!archiveToLoad && req.path === '/analytics' && typeof req.body?.archiveId === 'string') {
      archiveToLoad = req.body.archiveId;
    }
    if (archiveToLoad && db.findById(archiveToLoad)) await db.ensureArchiveLoaded(archiveToLoad);
    // Reads: pick up a newer saved copy unless this instance is mid-edit or it is a hot media redirect.
    if (archiveToLoad && db.findById(archiveToLoad) && ['GET', 'HEAD'].includes(req.method)
      && !req.path.includes('/media-object/') && !archiveMutationTails.has(archiveToLoad)) {
      // Signed-in owners/editors check on every read (they just saved and expect to see it);
      // anonymous visitors are throttled to one check per 2s per archive.
      await db.refreshArchiveIfStale(archiveToLoad, (req.headers.authorization || req.cookies?.mc_owner_token || req.cookies?.mc_editor_token) ? 0 : 2000);
    }

    const methodCanMutate = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const isTransientOperation = req.path.includes('/media/upload')
      || req.path.startsWith('/ai/');
    if (!methodCanMutate || isTransientOperation) return next();

    const requestPathMatch = req.path.match(/^\/(?:admin\/)?archives\/([^/]+)/);
    const requestArchiveId = requestPathMatch?.[1] && requestPathMatch[1] !== 'auth'
      ? requestPathMatch[1]
      : undefined;
    if (requestArchiveId && db.findById(requestArchiveId)) {
      await acquireArchiveMutationLock(requestArchiveId, res);
      // Edit the newest saved copy, not a stale in-memory one (forced check, under our lock).
      // An archive known only from the cross-instance index has no durable version
      // token yet: load the tenant row first or the first save mis-fires as a
      // create-collision (spurious conflict) instead of a compare-and-swap.
      if (!isTransientOperation) {
        await db.ensureArchiveLoaded(requestArchiveId);
        await db.refreshArchiveIfStale(requestArchiveId, 0);
      }
    }
    const beforeState = requestArchiveId ? db.captureArchiveState(requestArchiveId) : undefined;

    const sendJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const statusCode = res.statusCode;
      if (statusCode >= 400) return sendJson(body);

      const responseBody = body && typeof body === 'object' ? body as Record<string, any> : {};
      const pathMatch = req.path.match(/^\/(?:admin\/)?archives\/([^/]+)/);
      const pathArchiveId = pathMatch?.[1] && pathMatch[1] !== 'auth' ? pathMatch[1] : undefined;
      const archiveId = pathArchiveId
        || responseBody.archive?.id
        || responseBody.archiveId;
      const persistence = archiveId ? db.persistArchive(archiveId) : db.persist();
      // Session-issuing auth responses (contributor/viewer PIN and legacy owner
      // recovery) must wait for Turso. Otherwise an immediate follow-up request
      // can land on another serverless instance before the new token exists there.
      // session-cookie does not issue a new session, so it may stay non-blocking.
      const nonBlockingAuth = req.path.endsWith('/auth/session-cookie');

      if (nonBlockingAuth) {
        sendJson(body);
        void persistence.catch((error) => console.error('Failed to save authentication activity:', error));
        return res;
      }

      void persistence
        .then(() => {
          if (!res.headersSent) sendJson(body);
        })
        .catch((error) => {
          // Write conflict: another instance saved this archive between our read
          // and our write. db already reloaded the winning copy - do NOT roll it
          // back over the winner; tell the editor to refresh and retry instead of
          // silently losing either side's work.
          if ((error as { code?: string })?.code === 'TENANT_CONFLICT') {
            if (!res.headersSent) {
              res.status(409);
              sendJson({
                error: 'This archive was edited elsewhere at the same moment, so this change was not saved.',
                code: 'edit-conflict'
              });
            }
            return;
          }
          console.error('Failed to save archive data:', error);
          if (archiveId) db.restoreArchiveState(archiveId, beforeState);
          if (!res.headersSent) {
            const status = error instanceof Error
              ? error.message.match(/Supabase save failed \((\d+)\)/)?.[1]
              : undefined;
            res.status(503);
            sendJson({
              error: 'The change could not be saved to durable storage.',
              storageCode: status ? `storage-${status}` : 'storage-unavailable'
            });
          }
        });
      return res;
    }) as typeof res.json;
    next();
  } catch (error) {
    next(error);
  }
});

/**
 * Helper to extract and verify session from request
 */
function expectedArchiveIdForRequest(req: Request): string | undefined {
  const directId = req.params?.id;
  if (directId) {
    const directArchive = db.findById(directId) || db.findBySlug(directId);
    if (directArchive) return directArchive.id;
  }

  const routeSlug = req.params?.workspaceSlug || req.params?.slug;
  if (routeSlug) return db.findBySlug(routeSlug)?.id;
  return undefined;
}

function getAuthContext(req: Request): { archiveId?: string; role: 'owner' | 'contributor' | 'viewer' | 'none' } {
  const authHeader = req.headers.authorization;
  const candidates = [
    authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : '',
    req.cookies?.mc_owner_token,
    req.cookies?.mc_editor_token,
    req.cookies?.mc_viewer_token
  ].filter((token): token is string => Boolean(token));

  const expectedArchiveId = expectedArchiveIdForRequest(req);
  let firstValid: { archiveId?: string; role: 'owner' | 'contributor' | 'viewer' | 'none' } | undefined;

  for (const token of candidates) {
    const verification = verifySignedToken(token);
    if (!verification.valid || !verification.archiveId || !verification.role) continue;
    const context = { archiveId: verification.archiveId, role: verification.role };
    firstValid ||= context;
    if (!expectedArchiveId || verification.archiveId === expectedArchiveId) return context;
  }

  // When the route identifies a specific archive, a valid cookie for a
  // different archive must never mask the matching editor/viewer cookie.
  if (expectedArchiveId) return { role: 'none' };
  return firstValid || { role: 'none' };
}

function adminPreviewMediaCookieName(archiveId: string): string {
  return `mc_preview_media_${archiveId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function hasAdminPreviewMediaAccess(req: Request, archiveId: string): boolean {
  return verifyMediaPreviewToken(req.cookies?.[adminPreviewMediaCookieName(archiveId)], archiveId);
}

function setSessionCookie(
  res: Response,
  token: string,
  role: 'owner' | 'contributor' | 'viewer'
) {
  const cookieName = role === 'owner'
    ? 'mc_owner_token'
    : role === 'contributor'
      ? 'mc_editor_token'
      : 'mc_viewer_token';
  const durationHours = role === 'owner' ? 24 * 30 : role === 'contributor' ? 2 : 24;
  res.cookie(cookieName, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: durationHours * 60 * 60 * 1000
  });
}

// Apply tenant visibility consistently to subresources, not just page loaders.
apiRouter.use('/archives/:id', (req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/auth/') || ['auth', 'by-slug', 'by-workspace'].includes(req.params.id)) return next();
  const archive = db.findById(req.params.id);
  if (!archive || archive.deletedAt) return res.status(404).json({ error: 'Archive not found.' });
  const auth = getAuthContext(req);
  const ownSession = auth.archiveId === archive.id && auth.role !== 'none';
  const adminPreviewMediaAccess =
    ['GET', 'HEAD'].includes(req.method)
    && req.path.startsWith('/media-object/')
    && hasAdminPreviewMediaAccess(req, archive.id);
  if (adminPreviewMediaAccess) res.locals.adminPreviewMediaAccess = true;
  if ((archive.visibility === 'private' || archive.deploymentStatus !== 'deployed') && !ownSession && !adminPreviewMediaAccess) {
    return res.status(403).json({ error: 'Archive access required.' });
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (ownSession && auth.role === 'viewer') return res.status(403).json({ error: 'Permission denied.' });
    if (auth.role === 'contributor' && ownSession && (
      archive.contributionMode === 'owner-only' ||
      (archive.contributionMode === 'open' && ['PUT', 'PATCH', 'DELETE'].includes(req.method))
    )) return res.status(403).json({ error: 'Permission denied.' });
  }
  res.setHeader('Cache-Control', 'private, no-store');
  return next();
});

/**
 * Extracts human-readable device and IP hints for access transparency logs
 */
function extractClientInfo(req: Request) {
  const ua = req.headers['user-agent'] || '';
  let device = 'Web Browser';
  if (/iPad|iPhone|iPod/.test(ua)) device = 'iOS Device';
  else if (/Android/.test(ua)) device = 'Android Device';
  else if (/Macintosh|Mac OS X/.test(ua)) device = 'Mac';
  else if (/Windows/.test(ua)) device = 'Windows PC';
  else if (/Linux/.test(ua)) device = 'Linux Device';

  const rawIp = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
  const ipHint = rawIp.split(',')[0].trim();

  return { device, ipHint };
}

/**
 * Sanitizes archive to never return sensitive hashes or private fields
 */
function sanitizeArchive(archive: Archive): Partial<Archive> {
  const { editorPinHash, viewerPinHash, recoveryKeyHash, ...safe } = archive;
  const members = db.getMembers(archive.id);
  const media = db.getMediaItems(archive.id);
  // Before profiles are added, preserve the owner's planned yearbook size.
  // The previous response overwrote it with zero after an edit path omitted it.
  const actualMembersCount = members.length > 0 ? members.length : (archive.approxPeopleCount ?? 0);
  const actualMediaCount = media.length > 0 ? media.length : 0;
  return {
    ...safe,
    saveVersion: archiveSaveVersion(archive),
    approxPeopleCount: actualMembersCount,
    membersCount: actualMembersCount,
    mediaCount: actualMediaCount
  };
}

// ==========================================
// 1. ARCHIVES MANAGEMENT & WORKSPACE CREATION
// ==========================================

// Create a new archive workspace (Step 5 in flow - BEFORE domain choice)
apiRouter.post('/archives', (req: Request, res: Response) => {
  try {
    if (process.env.NODE_ENV === 'production' && !db.hasDurableStorage()) {
      return res.status(503).json({
        error: 'Archive creation is temporarily unavailable because durable storage is not configured.'
      });
    }
    const schema = z.object({
      archiveType: z.enum(['school', 'college', 'university', 'workplace', 'team', 'trip', 'reunion', 'club', 'custom']),
      title: z.string().min(2).max(100),
      organizationName: z.string().min(2).max(100),
      subtitle: z.string().max(300).optional(),
      startYear: z.number().int().min(1900).max(2100),
      endYear: z.number().int().min(1900).max(2100),
      batchLabel: z.string().max(50).optional(),
      approxPeopleCount: z.number().int().optional(),
      themeId: z.enum(['midnight-cinema', 'heritage-noir', 'aurora-glass', 'paper-polaroids', 'neon-afterglow', 'forest-chronicle']),
      visibility: z.enum(['public', 'unlisted', 'private']),
      contributionMode: z.enum(['owner-only', 'pin-protected', 'open']),
      editorPin: z.string().optional(),
      viewerPin: z.string().optional(),
      recoveryKey: z.string().min(10)
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.format() });
    }

    const data = parsed.data;

    if (data.endYear < data.startYear) {
      return res.status(400).json({ error: 'The ending year must be the same as or after the starting year.' });
    }
    if (data.contributionMode === 'pin-protected' && (!data.editorPin || !data.editorPin.trim())) {
      return res.status(400).json({ error: 'PIN-protected contribution needs a contributor PIN. Set one now or choose a different contribution mode.' });
    }
    if (data.visibility === 'private' && (!data.viewerPin || !/^\d{4}$|^\d{6}$/.test(data.viewerPin.trim()))) {
      return res.status(400).json({ error: 'Private archives require a separate 4 or 6 digit viewer PIN.' });
    }
    if (data.editorPin && !evaluatePin(data.editorPin).isAllowed) return res.status(400).json({ error: evaluatePin(data.editorPin).message });
    if (data.viewerPin && !evaluatePin(data.viewerPin).isAllowed) return res.status(400).json({ error: evaluatePin(data.viewerPin).message });
    if (data.editorPin && data.viewerPin && data.editorPin.trim() === data.viewerPin.trim()) return res.status(400).json({ error: 'Viewer and contributor PINs must be different.' });

    // Generate unique internal workspace identifier
    const archiveId = `arc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const workspaceSlug = `ws-${Math.random().toString(36).substring(2, 10)}`;
    const defaultSlug = sanitizeSlug(data.title) || `archive-${Math.random().toString(36).substring(2, 6)}`;

    // Hash PIN if provided
    let editorPinHash: string | undefined = undefined;
    if (data.contributionMode === 'pin-protected' && data.editorPin) {
      editorPinHash = bcrypt.hashSync(data.editorPin.trim(), 10);
    }
    const viewerPinHash = data.visibility === 'private' && data.viewerPin
      ? bcrypt.hashSync(data.viewerPin.trim(), 10)
      : undefined;

    // Hash Recovery Key
    const recoveryKeyHash = bcrypt.hashSync(data.recoveryKey.trim(), 10);

    const defaultSettings: ArchiveSettings = {
      allowAnonymousWall: true,
      requireWallApproval: false,
      allowMediaDownloads: true,
      allowMemberMessages: true,
      allowPublicSearch: true,
      enableProfanityFilter: false,
      enableBackgroundMusic: false,
      heroButtonText: 'Step Back in Time',
      heroSecondaryText: 'Explore Our Story',
      customClosingTitle: 'Until We Meet Again',
      customClosingNote: 'Every chapter deserves a place to live.'
    };

    const newArchive: Archive = {
      id: archiveId,
      workspaceSlug,
      slug: defaultSlug,
      domainStatus: 'pending',
      title: data.title,
      organizationName: data.organizationName,
      subtitle: data.subtitle || '',
      archiveType: data.archiveType,
      startYear: data.startYear,
      endYear: data.endYear,
      batchLabel: data.batchLabel || `Class of ${data.endYear}`,
      approxPeopleCount: data.approxPeopleCount,
      themeId: data.themeId,
      visibility: data.visibility,
      contributionMode: data.contributionMode,
      editorPinHash,
      viewerPinHash,
      recoveryKeyHash,
      deploymentStatus: 'draft', // Created in draft workspace first!
      isHiddenFromExplore: true,
      settings: defaultSettings,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    newArchive.saveVersion = stampSaveVersion(newArchive);

    db.createArchive(newArchive);

    // Initialize default standard sections
    const defaultSections: Section[] = [
      { id: `sec-${archiveId}-1`, archiveId, stableType: 'hero', navigationLabel: 'Home', displayTitle: newArchive.title, description: newArchive.subtitle, position: 0, isVisible: true },
      { id: `sec-${archiveId}-2`, archiveId, stableType: 'timeline', navigationLabel: 'Our Journey', displayTitle: 'Our Journey', description: 'Milestones, breakthroughs, and unforgettable days.', layout: 'vertical-cinematic', position: 1, isVisible: true },
      { id: `sec-${archiveId}-3`, archiveId, stableType: 'members', navigationLabel: 'People', displayTitle: 'The People', description: 'The faces and voices that defined this era.', position: 2, isVisible: true },
      { id: `sec-${archiveId}-4`, archiveId, stableType: 'media-vault', navigationLabel: 'Media Vault', displayTitle: 'The Memory Vault', description: 'Photographs, candid snapshots, and recorded moments.', position: 3, isVisible: true },
      { id: `sec-${archiveId}-5`, archiveId, stableType: 'memory-wall', navigationLabel: 'Memory Wall', displayTitle: 'The Memory Wall', description: 'Leave your notes, inside jokes, and heartfelt messages.', position: 4, isVisible: true },
      { id: `sec-${archiveId}-6`, archiveId, stableType: 'closing', navigationLabel: 'Farewell', displayTitle: 'The Closing Note', description: 'A final tribute to this chapter.', position: 5, isVisible: true }
    ];

    db.setSections(archiveId, defaultSections, 'owner');

    // Create 30-day Owner Session Token
    const ownerToken = createSignedToken(archiveId, 'owner', 24 * 30);
    setSessionCookie(res, ownerToken, 'owner');

    return res.status(201).json({
      success: true,
      archive: sanitizeArchive(newArchive),
      workspaceSlug,
      ownerToken
    });
  } catch (err: any) {
    console.error('Error creating archive:', err);
    return res.status(500).json({ error: 'Failed to create archive workspace.' });
  }
});

// List public archives for the Explore page
apiRouter.get('/archives', (_req: Request, res: Response) => {
  const archives = db.listPublicArchives().map(sanitizeArchive);
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
  return res.json({ archives });
});

apiRouter.get('/platform-settings', (_req: Request, res: Response) => {
  return res.json({ settings: db.getPlatformSettings() });
});

apiRouter.get('/admin/archives', (req: Request, res: Response) => {
  if (!hasPlatformAdminAccess(req)) return res.status(403).json({ error: 'Platform owner access required.' });
  const archives = Array.from(db.archives.values())
    .filter((archive) => !archive.deletedAt)
    .map(sanitizeArchive);
  return res.json({ archives });
});

apiRouter.get('/admin/share-activity', async (req: Request, res: Response, next: NextFunction) => {
  if (!hasPlatformAdminAccess(req)) return res.status(403).json({ error: 'Platform owner access required.' });
  try {
    // The owner dashboard must not fan out to every archive snapshot just to
    // render a non-essential activity feed. That made one slow Supabase row
    // turn the whole dashboard into a false "0 archives" state.
    const activity = db.getShareActivity(undefined, 100).map((entry) => {
      const archive = db.findById(entry.archiveId);
      return {
        ...entry,
        archiveTitle: archive?.title || 'Deleted archive',
        archiveSlug: archive?.slug || archive?.workspaceSlug || ''
      };
    });
    return res.json({ activity });
  } catch (error) {
    return next(error);
  }
});

// Read-only platform-owner preview for every archive, including drafts and
// private/unlisted pages. This never returns owner tokens, PIN hashes,
// recovery keys, or session credentials.
apiRouter.get('/admin/archives/:id/preview', (req: Request, res: Response) => {
  if (!hasPlatformAdminAccess(req)) {
    return res.status(403).json({ error: 'Platform owner access required.' });
  }

  const archive = db.findById(req.params.id);
  if (!archive || archive.deletedAt) {
    return res.status(404).json({ error: 'Archive not found.' });
  }

  const previewToken = createMediaPreviewToken(archive.id, 15);
  res.cookie(adminPreviewMediaCookieName(archive.id), previewToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: `/api/archives/${archive.id}/media-object`,
    maxAge: 15 * 60 * 1000
  });

  return res.json({
    archive: sanitizeArchive(archive),
    sections: db.getSections(archive.id),
    timeline: db.getTimelineEvents(archive.id),
    members: db.getMembers(archive.id),
    media: db.getMediaItems(archive.id),
    wall: db.getWallPosts(archive.id),
    albums: db.getAlbums(archive.id),
    readOnly: true
  });
});

apiRouter.put('/admin/platform-settings', (req: Request, res: Response) => {
  if (!hasPlatformAdminAccess(req)) return res.status(403).json({ error: 'Platform owner access required.' });
  const { instagram, email, displayHandle } = req.body || {};
  if (instagram !== undefined && (typeof instagram !== 'string' || instagram.length > 300)) return res.status(400).json({ error: 'Instagram link is invalid.' });
  if (email !== undefined && (typeof email !== 'string' || email.length > 160)) return res.status(400).json({ error: 'Email is invalid.' });
  if (displayHandle !== undefined && (typeof displayHandle !== 'string' || displayHandle.length > 80)) return res.status(400).json({ error: 'Display handle is invalid.' });
  return res.json({ settings: db.updatePlatformSettings({ instagram, email, displayHandle }) });
});

// Lookup archive by public slug OR workspace slug
apiRouter.get('/archives/by-slug/:slug', (req: Request, res: Response) => {
  const { slug } = req.params;
  const archive = db.findBySlug(slug);
  if (!archive) {
    return res.status(404).json({ error: 'Memory archive not found.' });
  }

  const auth = getAuthContext(req);
  const canViewPrivate = auth.archiveId === archive.id && ['owner', 'contributor', 'viewer'].includes(auth.role);
  if (archive.deletedAt || (archive.deploymentStatus !== 'deployed' && !canViewPrivate)) {
    return res.status(404).json({ error: 'Memory archive not found.' });
  }
  if (archive.visibility === 'private' && !canViewPrivate) {
    return res.json({ archive: { id: archive.id, slug: archive.slug, title: archive.title, visibility: 'private' }, locked: true });
  }

  // Load all associated tenant data
  const sections = db.getSections(archive.id);
  const timeline = db.getTimelineEvents(archive.id);
  const members = db.getMembers(archive.id);
  const media = db.getMediaItems(archive.id);
  const wall = db.getWallPosts(archive.id);
  const albums = db.getAlbums(archive.id);

  if (archive.visibility === 'public' && auth.role === 'none') {
    res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=25');
  } else {
    res.setHeader('Cache-Control', 'private, no-store');
  }

  const body = {
    archive: sanitizeArchive(archive),
    sections,
    timeline,
    members,
    media,
    wall,
    albums
  };
  // Anonymous visitors of a public, deployed archive only (never owners/editors).
  return res.json(auth.role === 'none' ? rewritePublicMediaUrls(archive, body) : body);
});

// Lookup archive by workspace slug (direct alias for workspace editor)
apiRouter.get('/archives/by-workspace/:workspaceSlug', (req: Request, res: Response) => {
  const { workspaceSlug } = req.params;
  const archive = db.findBySlug(workspaceSlug);
  if (!archive) {
    return res.status(404).json({ error: 'Workspace memory archive not found.' });
  }

  const auth = getAuthContext(req);
  if (auth.archiveId !== archive.id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(401).json({ error: 'Unlock this workspace with its owner recovery key or use Contribute with the editor PIN.' });
  }

  const sections = db.getSections(archive.id);
  const timeline = db.getTimelineEvents(archive.id);
  const members = db.getMembers(archive.id);
  const media = db.getMediaItems(archive.id);
  const wall = db.getWallPosts(archive.id);
  const albums = db.getAlbums(archive.id);

  res.setHeader('Cache-Control', 'private, no-store');

  return res.json({
    archive: sanitizeArchive(archive),
    sections,
    timeline,
    members,
    media,
    wall,
    albums,
    accessRole: auth.role
  });
});

// Lookup archive by ID
apiRouter.get('/archives/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const archive = db.findById(id);
  if (!archive) {
    return res.status(404).json({ error: 'Archive not found.' });
  }
  const auth = getAuthContext(req);
  const authorized = auth.archiveId === archive.id && ['owner', 'contributor', 'viewer'].includes(auth.role);
  if ((archive.visibility === 'private' || archive.deploymentStatus !== 'deployed') && !authorized) {
    return res.status(403).json({ error: 'Archive access required.' });
  }

  const sections = db.getSections(archive.id);
  const timeline = db.getTimelineEvents(archive.id);
  const members = db.getMembers(archive.id);
  const media = db.getMediaItems(archive.id);
  const wall = db.getWallPosts(archive.id);
  const albums = db.getAlbums(archive.id);

  if (archive.visibility === 'public' && archive.deploymentStatus === 'deployed' && auth.role === 'none') {
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
  } else {
    res.setHeader('Cache-Control', 'private, no-store');
  }

  const body = {
    archive: sanitizeArchive(archive),
    sections,
    timeline,
    members,
    media,
    wall,
    albums
  };
  return res.json(auth.role === 'none' ? rewritePublicMediaUrls(archive, body) : body);
});

// Update archive details (owner only for settings/permissions, contributor for safe fields)
apiRouter.patch('/archives/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);

  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can change archive-wide settings.' });
  }

  const updates: Partial<Archive> = {};
  const body = req.body;

  const currentArchive = db.findById(id);
  if (!currentArchive) return res.status(404).json({ error: 'Archive not found.' });

  // Fields both owner & contributor can modify
  if (body.title) updates.title = body.title;
  if (body.organizationName) updates.organizationName = body.organizationName;
  if (body.subtitle !== undefined) updates.subtitle = body.subtitle;
  if (body.themeId) updates.themeId = body.themeId;
  if (body.batchLabel !== undefined) updates.batchLabel = body.batchLabel;
  if (body.approxPeopleCount !== undefined) {
    const count = Number(body.approxPeopleCount);
    // 0 means "not specified" - archive reads recompute this field as 0 when
    // the yearbook is empty, so rejecting 0 here traps those archives in a
    // save loop when the editor sends back what it loaded.
    if (!Number.isInteger(count) || count < 0 || count > 100000) {
      return res.status(400).json({ error: 'Yearbook member count must be a whole number between 0 and 100000.' });
    }
    updates.approxPeopleCount = count;
  }
  if (body.settings) updates.settings = { ...db.findById(id)?.settings, ...body.settings } as any;

  // Owner-only fields
  if (auth.role === 'owner') {
    if (body.visibility) updates.visibility = body.visibility;
    if (body.contributionMode) updates.contributionMode = body.contributionMode;
    if (body.editorPin) {
      if (!evaluatePin(body.editorPin).isAllowed) return res.status(400).json({ error: evaluatePin(body.editorPin).message });
      updates.editorPinHash = bcrypt.hashSync(body.editorPin.trim(), 10);
    }
    if (body.viewerPin) {
      if (!evaluatePin(body.viewerPin).isAllowed) return res.status(400).json({ error: evaluatePin(body.viewerPin).message });
      updates.viewerPinHash = bcrypt.hashSync(body.viewerPin.trim(), 10);
    }
  }

  // Stale full-object guard, fail closed. The editor PATCHes the whole archive
  // object, so a client working from an old copy (second tab, recovered
  // on-device draft, retry of a pre-conflict snapshot) would silently overwrite
  // fields it never saw. Every archive-level PATCH must name the save version
  // it is based on, and it must match the current authoritative token. Checked
  // after request validation (a malformed body still earns a 400) and before
  // the mutation; the durable CAS remains the atomic backstop for the persist.
  if (typeof body.baseVersion !== 'string') {
    return res.status(409).json({
      error: 'This change could not be checked against the current saved state, so it was not saved.',
      code: 'missing-save-base'
    });
  }
  if (body.baseVersion !== archiveSaveVersion(currentArchive)) {
    return res.status(409).json({
      error: 'This archive was edited elsewhere at the same moment, so this change was not saved.',
      code: 'edit-conflict'
    });
  }

  const updated = db.updateArchive(id, updates, auth.role);
  if (!updated) return res.status(404).json({ error: 'Archive not found.' });

  // Log successful edit in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'editor_save',
    actorRole: auth.role === 'owner' ? 'owner' : 'contributor',
    summary: 'Archive Settings & Content Saved',
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.json({ success: true, archive: sanitizeArchive(updated) });
});

// ==========================================
// 2. SLUG AVAILABILITY & FINAL DEPLOYMENT (LAST STEP)
// ==========================================

// Check slug availability with alternatives suggestion
apiRouter.get('/domains/check-slug', (req: Request, res: Response) => {
  const rawSlug = (req.query.slug as string) || '';
  const currentArchiveId = (req.query.archiveId as string) || undefined;
  const slug = sanitizeSlug(rawSlug);

  const validation = validateSlug(slug);
  if (!validation.valid) {
    return res.json({
      slug,
      available: false,
      reason: validation.error
    });
  }

  const available = db.isSlugAvailable(slug, currentArchiveId);
  if (available) {
    return res.json({ slug, available: true });
  }

  // Generate alternatives if taken
  const base = slug.replace(/-\d+$/, '');
  const alternatives = [
    `${base}-class-${new Date().getFullYear()}`,
    `${base}-batch`,
    `${base}-memories`,
    `${base}-archive`,
    `${base}-story`
  ].filter((alt) => db.isSlugAvailable(alt, currentArchiveId));

  return res.json({
    slug,
    available: false,
    reason: 'This address is already in use by another archive.',
    suggestedAlternatives: alternatives.slice(0, 4)
  });
});

// Custom domains stay disabled until real DNS ownership and SSL verification are
// configured. Never claim that an unverified hostname is ready for deployment.
apiRouter.post('/domains/verify', (_req: Request, res: Response) => {
  return res.status(501).json({
    verified: false,
    status: 'unavailable',
    error: 'Custom-domain verification is not configured. Use the path or platform subdomain address.'
  });
});

// Final deployment step: ONLY called immediately before publishing!
apiRouter.post('/archives/:id/deploy', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);

  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can deploy or publish the website.' });
  }

  const { finalSlug, customDomain } = req.body;
  if (customDomain) {
    return res.status(501).json({ error: 'Custom-domain publishing is not configured. Choose a platform address.' });
  }
  const cleanSlug = sanitizeSlug(finalSlug || '');

  const val = validateSlug(cleanSlug);
  if (!val.valid) {
    return res.status(400).json({ error: val.error });
  }

  // Atomic availability re-check on server
  if (!db.isSlugAvailable(cleanSlug, id)) {
    return res.status(409).json({ error: 'The requested address was claimed just now. Please pick an alternative.' });
  }

  const updates: Partial<Archive> = {
    slug: cleanSlug,
    customDomain: customDomain ? customDomain.trim() : undefined,
    domainStatus: 'verified',
    deploymentStatus: 'deployed',
    publishedAt: new Date().toISOString()
  };

  const deployed = db.updateArchive(id, updates, 'owner');
  if (!deployed) return res.status(404).json({ error: 'Archive not found.' });

  // Log deployment in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'deploy_attempt',
    actorRole: 'owner',
    summary: `Live Deployment Published to /s/${cleanSlug}`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.json({
    success: true,
    archive: sanitizeArchive(deployed),
    publicUrl: `/s/${cleanSlug}`,
    subdomainUrl: `https://${cleanSlug}.oncehere.app`
  });
});

// Unpublish archive
apiRouter.post('/archives/:id/unpublish', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);

  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can unpublish this archive.' });
  }

  const updated = db.updateArchive(id, { deploymentStatus: 'unpublished' }, 'owner');
  return res.json({ success: true, archive: sanitizeArchive(updated!) });
});

// Delete archive (soft delete)
apiRouter.delete('/archives/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);

  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can delete this archive.' });
  }

  const success = db.deleteArchive(id);
  if (!success) return res.status(404).json({ error: 'Archive not found.' });
  return res.json({ success });
});

// Platform-owner deletion. This is intentionally separate from archive-owner
// deletion: only the private Render environment variable can authorize it.
apiRouter.delete('/admin/archives/:id', (req: Request, res: Response) => {
  if (!process.env.PLATFORM_ADMIN_KEY) {
    return res.status(503).json({ error: 'Platform admin access has not been configured.' });
  }
  if (!hasPlatformAdminAccess(req)) {
    return res.status(403).json({ error: 'Platform owner access required.' });
  }

  const success = db.deleteArchive(req.params.id);
  if (!success) return res.status(404).json({ error: 'Archive not found.' });
  return res.json({ success: true });
});

apiRouter.post('/admin/archives/:id/unpublish', (req: Request, res: Response) => {
  if (!hasPlatformAdminAccess(req)) return res.status(403).json({ error: 'Platform owner access required.' });
  const archive = db.updateArchive(req.params.id, { deploymentStatus: 'unpublished' }, 'owner');
  if (!archive) return res.status(404).json({ error: 'Archive not found.' });
  return res.json({ success: true, archive: sanitizeArchive(archive) });
});

// Hide or restore an archive in Explore without changing its public URL or
// publication state. Unhiding also repairs archives hidden by the legacy
// owner-tool action, which used to mark them as unpublished.
apiRouter.post('/admin/archives/:id/explore-visibility', (req: Request, res: Response) => {
  if (!process.env.PLATFORM_ADMIN_KEY) {
    return res.status(503).json({ error: 'Platform admin access has not been configured.' });
  }
  if (!hasPlatformAdminAccess(req)) {
    return res.status(403).json({ error: 'Platform owner access required.' });
  }

  const existing = db.findById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Archive not found.' });
  if (existing.id.startsWith('demo-')) {
    return res.status(403).json({ error: 'Demo archives are protected.' });
  }

  const parsed = z.object({ isHiddenFromExplore: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Explore visibility value is invalid.' });
  }

  const updates: Partial<Archive> = {
    isHiddenFromExplore: parsed.data.isHiddenFromExplore
  };

  // Discovery approval never overrides the creator's privacy or publishes a draft.

  const archive = db.updateArchive(req.params.id, updates, 'owner');
  return res.json({ success: true, archive: sanitizeArchive(archive!) });
});

// ==========================================
// 3. AUTHENTICATION & ACCESS AUDIT LOGS
// ==========================================

// Get Access History for the archive (Last 5 PIN entries or edit attempts)
apiRouter.get('/archives/:id/access-history', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || auth.role !== 'owner') return res.status(403).json({ error: 'Owner access required.' });
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 5;
  const safeLimit = isNaN(limit) ? 5 : Math.min(Math.max(limit, 1), 20);
  
  const logs = db.getAccessLogs(id, safeLimit);
  return res.json({ success: true, logs });
});

// Verify contributor PIN with Rate Limiting (max 5 failed attempts per 15 min)
apiRouter.post('/archives/:id/auth/pin', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { pin } = req.body;
  const ip = req.ip || req.socket.remoteAddress || 'client';

  if (!pin || typeof pin !== 'string') {
    return res.status(400).json({ error: 'Numeric PIN is required.' });
  }

  const result = await verifyArchivePin(id, pin, ip);
  if (!result.success) {
    return res.status(result.storageError ? 503 : 401).json({ error: result.error, lockedUntil: result.lockedUntil });
  }

  // Log successful PIN entry
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'pin_entry',
    actorRole: 'contributor',
    summary: 'Successful Contributor PIN Entry',
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  setSessionCookie(res, result.token!, 'contributor');
  return res.json({ success: true, token: result.token });
});

// Verify the separate private-viewer PIN. This never grants editing rights.
apiRouter.post('/archives/:id/auth/viewer-pin', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { pin } = req.body;
  if (!pin || typeof pin !== 'string' || !/^\d{4}$|^\d{6}$/.test(pin.trim())) {
    return res.status(400).json({ error: 'Enter the 4 or 6 digit viewer PIN.' });
  }
  const result = await verifyViewerPin(id, pin, req.ip || req.socket.remoteAddress || 'client');
  if (!result.success) return res.status(result.storageError ? 503 : 401).json({ error: result.error, lockedUntil: result.lockedUntil });
  setSessionCookie(res, result.token!, 'viewer');
  return res.json({ success: true, token: result.token });
});

// Convert an existing bearer session into an HTTP-only cookie. Native image and
// video elements cannot attach Authorization headers, so this secure same-origin
// handoff lets protected media requests authenticate without exposing tokens in
// media URLs or client-readable cookies.
apiRouter.post('/archives/:id/auth/session-cookie', (req: Request, res: Response) => {
  const bearer = req.headers.authorization;
  if (!bearer?.startsWith('Bearer ')) {
    return res.status(400).json({ error: 'Bearer session required.' });
  }
  const auth = getAuthContext(req);
  if (auth.archiveId !== req.params.id || auth.role === 'none') {
    return res.status(401).json({ error: 'Archive session required.' });
  }
  setSessionCookie(res, bearer.substring(7), auth.role);
  return res.json({ success: true });
});

// Verify owner recovery key (by specific ID)
apiRouter.post('/archives/:id/auth/recovery', limitRecoveryAttempts, (req: Request, res: Response) => {
  const { id } = req.params;
  const { recoveryKey } = req.body;

  if (!recoveryKey || typeof recoveryKey !== 'string' || recoveryKey.length > 512) {
    return res.status(400).json({ error: 'Recovery key is required.' });
  }

  const result = verifyOwnerRecoveryKey(id, recoveryKey);
  if (!result.success) {
    return res.status(401).json({ error: result.error });
  }

  setSessionCookie(res, result.token!, 'owner');

  // Log successful owner key recovery unlock
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'recovery_key_unlock',
    actorRole: 'owner',
    summary: 'Owner Recovery Key Authenticated',
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.json({ success: true, token: result.token });
});

// The original owner recovery key is a permanent ownership credential.
// Keep this endpoint only so stale clients get an explicit response; never rotate it.
apiRouter.post('/archives/:id/auth/recovery/regenerate', (_req: Request, res: Response) => {
  return res.status(405).json({
    error: 'Recovery key replacement is disabled. Keep the original owner recovery key as the permanent owner credential.'
  });
});

// Universal Archive Key Access (Direct Owner Login)
apiRouter.post('/archives/auth/key-access', limitRecoveryAttempts, async (req: Request, res: Response, next) => {
  try {
  const { key, identifier } = req.body;

  if (!key || typeof key !== 'string' || key.length > 512 || (identifier !== undefined && typeof identifier !== 'string')) {
    return res.status(400).json({ error: 'Please enter your owner recovery key.' });
  }

  const result = await findArchiveAndVerifyKey(key, identifier);

  if (!result.success || !result.archive) {
    return res.status(401).json({
      success: false,
      error: result.error || 'Invalid recovery key. Please check the complete key and try again.'
    });
  }

  await db.ensureArchiveLoaded(result.archive.id);

  // Log access in archive's access history
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(result.archive.id, {
    action: 'recovery_key_unlock',
    actorRole: 'owner',
    summary: 'Owner Recovery Key Login',
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  // Recovery must renew the browser's real server session, not only return a
  // token for transient React state. This keeps saves working after reloads
  // and replaces any stale owner cookie from an older deployment.
  setSessionCookie(res, result.token!, 'owner');

  return res.json({
    success: true,
    token: result.token,
    workspaceSlug: result.archive.workspaceSlug,
    slug: result.archive.slug,
    archive: sanitizeArchive(result.archive)
  });
  } catch (error) { next(error); }
});

// ==========================================
// 4. SECTIONS MANAGEMENT
// ==========================================

apiRouter.get('/archives/:id/sections', (req: Request, res: Response) => {
  const { id } = req.params;
  const sections = db.getSections(id);
  return res.json({ sections });
});

apiRouter.put('/archives/:id/sections', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const { sections } = req.body;
  if (!Array.isArray(sections)) {
    return res.status(400).json({ error: 'Invalid sections array.' });
  }

  const saved = db.setSections(id, sections, auth.role);

  // Log sections change
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'content_edit',
    actorRole: auth.role === 'owner' ? 'owner' : 'contributor',
    summary: `Updated Section Structure (${sections.length} sections)`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.json({ success: true, sections: saved });
});

// ==========================================
// 5. TIMELINE EVENTS
// ==========================================

apiRouter.get('/archives/:id/timeline', (req: Request, res: Response) => {
  const { id } = req.params;
  const events = db.getTimelineEvents(id);
  return res.json({ events });
});

apiRouter.post('/archives/:id/timeline', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  const archive = db.findById(id);

  if (!archive) return res.status(404).json({ error: 'Archive not found.' });

  // Open mode allows contribution, otherwise requires editor/owner session
  if (archive.contributionMode !== 'open' && (auth.archiveId !== id || auth.role === 'none')) {
    return res.status(403).json({ error: 'Permission denied. Please enter PIN to contribute.' });
  }

  const schema = z.object({
    title: z.string().min(2).max(100),
    description: z.string().min(2).max(1000),
    yearLabel: z.string().max(20),
    eventDate: z.string().optional(),
    icon: z.string().max(10).optional(),
    location: z.string().max(100).optional(),
    mediaUrl: z.string().optional(),
    tags: z.array(z.string()).optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Validation failed', details: parsed.error.format() });
  }
  if (parsed.data.mediaUrl && db.getTimelineEvents(id).filter((entry) => Boolean(entry.mediaUrl)).length >= R2_LIMITS.maxTimelineAttachments) {
    return res.status(413).json({ error: 'This archive already has the maximum of 20 Journey attachments.' });
  }
  if (isVideoMediaUrl(parsed.data.mediaUrl) && journeyVideoCount(id) >= R2_LIMITS.maxTimelineVideos) {
    return res.status(413).json({ error: `The Journey already has its maximum of ${R2_LIMITS.maxTimelineVideos} videos.` });
  }
  if (parsed.data.mediaUrl && !isVideoMediaUrl(parsed.data.mediaUrl)) {
    const photoError = photoQuotaError(id, 1);
    if (photoError) return res.status(413).json({ error: photoError });
  }

  const event: TimelineEvent = {
    id: `te-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    archiveId: id,
    title: parsed.data.title,
    description: parsed.data.description,
    yearLabel: parsed.data.yearLabel,
    eventDate: parsed.data.eventDate,
    icon: parsed.data.icon || '📍',
    location: parsed.data.location,
    mediaUrl: parsed.data.mediaUrl,
    ...previewFieldsFromBody(req.body, id),
    tags: parsed.data.tags || [],
    position: db.getTimelineEvents(id).length,
    isDraft: false,
    createdAt: new Date().toISOString()
  };

  db.addTimelineEvent(id, event);

  // Log edit in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'content_edit',
    actorRole: auth.role === 'owner' ? 'owner' : 'contributor',
    summary: `Added Timeline Milestone: "${event.title}"`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.status(201).json({ success: true, event });
});

apiRouter.put('/archives/:id/timeline/reorder', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }
  const parsed = z.object({ orderedIds: z.array(z.string().min(1)).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid milestone order.' });
  const events = db.reorderTimelineEvents(id, parsed.data.orderedIds);
  if (!events) return res.status(409).json({ error: 'Milestones changed. Refresh the list and try reordering again.' });
  return res.json({ success: true, events });
});

apiRouter.put('/archives/:id/members/reorder', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }
  const parsed = z.object({ orderedIds: z.array(z.string().min(1)).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid member order.' });
  const members = db.reorderMembers(id, parsed.data.orderedIds);
  if (!members) return res.status(409).json({ error: 'Members changed. Refresh the list and try reordering again.' });
  return res.json({ success: true, members });
});

apiRouter.put('/archives/:id/media/reorder', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }
  const parsed = z.object({ orderedIds: z.array(z.string().min(1)).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid media order.' });
  const items = db.reorderMediaItems(id, parsed.data.orderedIds);
  if (!items) return res.status(409).json({ error: 'Media changed. Refresh the vault and try reordering again.' });
  return res.json({ success: true, items });
});

apiRouter.put('/archives/:id/wall/reorder', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Owner or editor access is required to reorder Memory Wall notes.' });
  }
  const parsed = z.object({ orderedIds: z.array(z.string().min(1)).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid Memory Wall order.' });
  const posts = db.reorderWallPosts(id, parsed.data.orderedIds, auth.role);
  if (!posts) return res.status(409).json({ error: 'Notes changed. Refresh the wall and try reordering again.' });
  return res.json({ success: true, posts });
});

apiRouter.patch('/archives/:id/timeline/:eventId', (req: Request, res: Response) => {
  const { id, eventId } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const { title, description, yearLabel, eventDate, icon, location, mediaUrl, tags, position, isDraft } = req.body;
  const existing = db.getTimelineEvents(id).find((event) => event.id === eventId);
  if (!existing) return res.status(404).json({ error: 'Event not found.' });

  // Replacing an existing attachment is allowed, but editing a text-only
  // milestone into a 21st attached milestone must obey the same Journey quota
  // as new milestones and signed uploads.
  const isAddingAttachment = mediaUrl !== undefined && Boolean(mediaUrl) && !existing.mediaUrl;
  if (
    isAddingAttachment &&
    db.getTimelineEvents(id).filter((entry) => Boolean(entry.mediaUrl)).length >= R2_LIMITS.maxTimelineAttachments
  ) {
    return res.status(413).json({
      error: `This archive already has the maximum of ${R2_LIMITS.maxTimelineAttachments} Journey attachments.`
    });
  }
  if (mediaUrl !== undefined && isVideoMediaUrl(mediaUrl) && journeyVideoCount(id, eventId) >= R2_LIMITS.maxTimelineVideos) {
    return res.status(413).json({ error: `The Journey already has its maximum of ${R2_LIMITS.maxTimelineVideos} videos.` });
  }
  if (isAddingAttachment && !isVideoMediaUrl(mediaUrl)) {
    const photoError = photoQuotaError(id, 1, eventId);
    if (photoError) return res.status(413).json({ error: photoError });
  }
  const updates = Object.fromEntries(Object.entries({
    title, description, yearLabel, eventDate, icon, location, mediaUrl, tags, position, isDraft
  }).filter(([, value]) => value !== undefined));
  const updated = db.updateTimelineEvent(id, eventId, updates);
  if (!updated) return res.status(404).json({ error: 'Event not found.' });
  return res.json({ success: true, event: updated });
});

apiRouter.delete('/archives/:id/timeline/:eventId', (req: Request, res: Response) => {
  const { id, eventId } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const success = db.deleteTimelineEvent(id, eventId);
  if (!success) return res.status(404).json({ error: 'Timeline event not found.' });
  return res.json({ success });
});

// ==========================================
// 6. MEMBERS & YEARBOOK
// ==========================================

apiRouter.get('/archives/:id/members', (req: Request, res: Response) => {
  const { id } = req.params;
  const members = db.getMembers(id);
  return res.json({ members });
});

apiRouter.post('/archives/:id/members', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  const archive = db.findById(id);

  if (!archive) return res.status(404).json({ error: 'Archive not found.' });
  if (archive.contributionMode !== 'open' && (auth.archiveId !== id || auth.role === 'none')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const schema = z.object({
    name: z.string().min(1).max(80),
    nickname: z.string().max(50).optional(),
    imageUrl: z.string().optional(),
    groupLabel: z.string().max(50).optional(),
    quote: z.string().max(250).optional(),
    memory: z.string().max(500).optional(),
    tags: z.array(z.string()).optional(),
    socialLinks: z.record(z.string(), z.string()).optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Validation failed', details: parsed.error.format() });
  }
  if (parsed.data.imageUrl && db.getMembers(id).filter((entry) => Boolean(entry.imageUrl)).length >= R2_LIMITS.maxMemberPortraits) {
    return res.status(413).json({ error: 'This archive already has the maximum of 250 Yearbook portraits.' });
  }

  const member: Member = {
    id: `mem-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    archiveId: id,
    name: parsed.data.name,
    nickname: parsed.data.nickname,
    imageUrl: parsed.data.imageUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=600&q=80',
    groupLabel: parsed.data.groupLabel,
    quote: parsed.data.quote,
    memory: parsed.data.memory,
    tags: parsed.data.tags || [],
    socialLinks: parsed.data.socialLinks,
    position: db.getMembers(id).length,
    createdAt: new Date().toISOString()
  };

  db.addMember(id, member);

  // Log edit in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'content_edit',
    actorRole: auth.role === 'owner' ? 'owner' : 'contributor',
    summary: `Added Member Profile: "${member.name}"`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.status(201).json({ success: true, member });
});

apiRouter.patch('/archives/:id/members/:memberId', (req: Request, res: Response) => {
  const { id, memberId } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const { name, nickname, imageUrl, groupLabel, quote, memory, tags, socialLinks, position } = req.body;
  const updates = Object.fromEntries(Object.entries({
    name, nickname, imageUrl, groupLabel, quote, memory, tags, socialLinks, position
  }).filter(([, value]) => value !== undefined));
  const updated = db.updateMember(id, memberId, updates);
  if (!updated) return res.status(404).json({ error: 'Member not found.' });
  return res.json({ success: true, member: updated });
});

apiRouter.delete('/archives/:id/members/:memberId', (req: Request, res: Response) => {
  const { id, memberId } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const success = db.deleteMember(id, memberId);
  if (!success) return res.status(404).json({ error: 'Member not found.' });
  return res.json({ success });
});

// Member individual memory messages
apiRouter.get('/archives/:id/members/:memberId/messages', (req: Request, res: Response) => {
  const { id, memberId } = req.params;
  const messages = db.getMemberMessages(id, memberId).filter(message => message.visibility === 'public' && !message.isHidden);
  // Public notes are the same for every visitor, so let the CDN and the browser
  // hold them briefly. Opening a second profile, or the same one again, is then
  // instant instead of another round trip to the origin.
  const archive = db.findById(id);
  const isPublic = archive?.visibility === 'public' && archive?.deploymentStatus === 'deployed';
  res.setHeader('Cache-Control', isPublic ? 'public, max-age=30, stale-while-revalidate=120' : 'private, no-store');
  return res.json({ messages });
});

apiRouter.post('/archives/:id/members/:memberId/messages', (req: Request, res: Response) => {
  const { id, memberId } = req.params;
  const { authorName, text, visibility } = req.body;

  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: 'Message text is required.' });
  }

  const msg: MemberMessage = {
    id: `mm-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    archiveId: id,
    memberId,
    authorName: authorName ? authorName.trim() : 'Anonymous Friend',
    text: text.trim().substring(0, 300),
    visibility: visibility === 'private' ? 'private' : 'public',
    isHidden: false,
    createdAt: new Date().toISOString()
  };

  db.addMemberMessage(id, msg);
  return res.status(201).json({ success: true, message: msg });
});

// ==========================================
// 7. MEDIA VAULT & UPLOADS
// ==========================================

const r2UploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(100),
  size: z.number().int().positive(),
  purpose: z.enum(['vault', 'portrait', 'timeline', 'wall']).default('vault')
});

function requireArchiveEditor(req: Request, archiveId: string, allowOpen = false) {
  const archive = db.findById(archiveId);
  if (!archive) return { error: 'Archive not found.', status: 404 as const };
  const auth = getAuthContext(req);
  const permitted = auth.archiveId === archiveId && (auth.role === 'owner' || auth.role === 'contributor');
  if (!permitted && !(allowOpen && archive.contributionMode === 'open')) {
    return { error: 'Permission denied.', status: 403 as const };
  }
  return { archive, auth };
}

async function checkUploadQuota(
  archiveId: string,
  purpose: 'vault' | 'portrait' | 'timeline' | 'wall',
  kind: 'image' | 'video',
  incomingBytes: number
) {
  const media = db.getMediaItems(archiveId);
  const timeline = db.getTimelineEvents(archiveId);
  const wallPosts = db.getWallPosts(archiveId, true);

  if (purpose === 'vault' && media.length >= R2_LIMITS.maxVaultAttachments) {
    return `This archive already has the maximum of ${R2_LIMITS.maxVaultAttachments} Media Vault attachments.`;
  }
  if (purpose === 'vault' && kind === 'video' && vaultVideoCount(archiveId) >= R2_LIMITS.maxVaultVideos) {
    return `The Media Vault already has its maximum of ${R2_LIMITS.maxVaultVideos} videos. Images can still be added until the ${R2_LIMITS.maxVaultAttachments}-attachment total is reached.`;
  }
  if (purpose === 'portrait' && db.getMembers(archiveId).filter((member) => Boolean(member.imageUrl)).length >= R2_LIMITS.maxMemberPortraits) {
    return 'This archive already has the maximum of 250 Yearbook portraits.';
  }
  if (purpose === 'timeline' && timeline.filter((event) => Boolean(event.mediaUrl)).length >= R2_LIMITS.maxTimelineAttachments) {
    return `This archive already has the maximum of ${R2_LIMITS.maxTimelineAttachments} Journey attachments.`;
  }
  if (purpose === 'timeline' && kind === 'video' && journeyVideoCount(archiveId) >= R2_LIMITS.maxTimelineVideos) {
    return `The Journey already has its maximum of ${R2_LIMITS.maxTimelineVideos} videos. Images can still be added until the ${R2_LIMITS.maxTimelineAttachments}-attachment total is reached.`;
  }
  if (purpose === 'wall' && kind === 'video' && wallVideoCount(archiveId) >= R2_LIMITS.maxWallVideos) {
    return `This Memory Wall already has its maximum of ${R2_LIMITS.maxWallVideos} videos. You can still post a note with a photo or text only.`;
  }
  if (purpose === 'wall' && kind === 'image' && wallPosts.filter((post) => Boolean(post.imageUrl)).length >= R2_LIMITS.maxWallImageAttachments) {
    return `This Memory Wall already has ${R2_LIMITS.maxWallImageAttachments} image attachments. You can still post a text-only Memory Note.`;
  }

  // Archive-wide photo allowance. Yearbook portraits are not part of it.
  if (kind === 'image' && purpose !== 'portrait') {
    const photoError = photoQuotaError(archiveId, 1);
    if (photoError) return photoError;
  }

  const storedBytes = await getArchiveStorageUsage(archiveId);
  if (storedBytes + incomingBytes > R2_LIMITS.maxTotalBytesPerArchive) return 'This archive would exceed its 500 MB total media allowance.';
  return null;
}

/**
 * Optional preview object reference (photo preview, or a video poster frame).
 * Returns nothing unless both halves are present and the key belongs to this
 * archive, so a caller can never point a preview at someone else's object.
 */
function previewFieldsFromBody(body: any, archiveId: string): { previewUrl?: string; previewStorageKey?: string } {
  const url = body?.previewUrl;
  const key = body?.previewStorageKey;
  if (typeof url !== 'string' || typeof key !== 'string') return {};
  if (!key.startsWith(`archives/${archiveId}/`)) return {};
  if (url !== publicObjectUrl(key)) return {};
  return { previewUrl: url, previewStorageKey: key };
}

function isVideoMediaUrl(url?: string): boolean {
  return Boolean(url && (/^data:video\//i.test(url) || /\.(mp4|webm|mov|m4v|ogv)(?:[?#]|$)/i.test(url)));
}

function wallVideoCount(archiveId: string): number {
  return db.getWallPosts(archiveId, true).filter((post) => isVideoMediaUrl(post.imageUrl)).length;
}

function vaultVideoCount(archiveId: string): number {
  return db.getMediaItems(archiveId).filter((item) => item.type === 'video').length;
}

function journeyVideoCount(archiveId: string, exceptTimelineEventId?: string): number {
  return db.getTimelineEvents(archiveId)
    .filter((event) => event.id !== exceptTimelineEventId && isVideoMediaUrl(event.mediaUrl)).length;
}

// Never relay media bytes through the application server. Older cached clients
// may still call this endpoint, so reject them without parsing or forwarding the
// request body. Clients must use the signed object-storage upload flow below.
apiRouter.put('/archives/:id/media/upload', (_req: Request, res: Response) => {
  return res.status(410).json({
    error: 'Server-relayed uploads are disabled. Refresh the page and retry the direct storage upload.',
    directUploadRequired: true
  });
});

apiRouter.post('/archives/:id/media/upload-url', async (req: Request, res: Response) => {
  const { id } = req.params;
  const access = requireArchiveEditor(req, id, true);
  if ('error' in access) return res.status(access.status).json({ error: access.error });
  if (!isR2Configured()) return res.status(503).json({ error: 'Object storage is not configured yet.' });

  const parsed = r2UploadSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid upload request.' });
  let kind: 'image' | 'video';
  try {
    kind = validateUpload(parsed.data.contentType, parsed.data.size);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid upload request.' });
  }
  let quotaError: string | null;
  try {
    quotaError = await checkUploadQuota(id, parsed.data.purpose, kind, parsed.data.size);
  } catch (error) {
    // A storage-side listing failure (provider outage, credentials, network)
    // must fail this request honestly, never crash the server process.
    console.error('Upload quota check failed:', error);
    return res.status(503).json({
      error: 'Storage upload could not be prepared. Retry the upload. If it still fails, refresh the page.',
      retryable: true
    });
  }
  if (quotaError) return res.status(413).json({ error: quotaError });
  try {
    const key = createObjectKey(id, parsed.data.contentType);
    const uploadUrl = await createUploadUrl(key, parsed.data.contentType, parsed.data.size);
    return res.json({
      uploadUrl,
      key,
      url: publicObjectUrl(key),
      storageKey: key,
      fileSize: parsed.data.size,
      contentType: parsed.data.contentType,
      type: kind,
      expiresIn: 600
    });
  } catch (error) {
    console.error('Upload authorization failed:', error);
    return res.status(503).json({
      error: 'Storage upload could not be prepared. Retry the upload. If it still fails, refresh the page.',
      retryable: true
    });
  }
});

apiRouter.post('/archives/:id/media/upload-complete', async (req: Request, res: Response) => {
  const { id } = req.params;
  const access = requireArchiveEditor(req, id, true);
  if ('error' in access) return res.status(access.status).json({ error: access.error });
  const parsed = r2UploadSchema.extend({ key: z.string().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success || !parsed.data.key.startsWith(`archives/${id}/`)) {
    return res.status(400).json({ error: 'Invalid upload completion request.' });
  }
  let kind: 'image' | 'video';
  try {
    kind = validateUpload(parsed.data.contentType, parsed.data.size);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid upload completion request.' });
  }
  try {
    await verifyObject(parsed.data.key, parsed.data.contentType, parsed.data.size);
    return res.json({
      success: true,
      url: publicObjectUrl(parsed.data.key),
      storageKey: parsed.data.key,
      fileSize: parsed.data.size,
      contentType: parsed.data.contentType,
      type: kind
    });
  } catch (error) {
    console.error('Uploaded object verification failed:', error);
    return res.status(503).json({
      error: 'The uploaded file could not be verified yet. Retry the upload. If it still fails, refresh the page.',
      retryable: true
    });
  }
});

apiRouter.get('/archives/:id/media', (req: Request, res: Response) => {
  const { id } = req.params;
  const media = db.getMediaItems(id);
  const albums = db.getAlbums(id);
  return res.json({ media, albums });
});

apiRouter.get('/archives/:id/media-object/:fileName', async (req: Request, res: Response) => {
  const { id, fileName } = req.params;
  const archive = db.findById(id);
  if (!archive || !/^[a-zA-Z0-9._-]+$/.test(fileName)) return res.status(404).json({ error: 'Media not found.' });
  const auth = getAuthContext(req);
  const adminPreviewMediaAccess = Boolean(res.locals.adminPreviewMediaAccess) || hasAdminPreviewMediaAccess(req, id);
  if (archive.visibility === 'private' && auth.archiveId !== id && !adminPreviewMediaAccess) {
    return res.status(401).json({ error: 'Viewer access is required.' });
  }
  // A derived preview or poster written by the backfill lives next to its
  // original under a suffix. The base object is what the archive record points
  // at, so the reference check runs against the base and the derived object is
  // served only when it really exists.
  const derivedMatch = fileName.match(/^(.*)\.(preview|poster)\.webp$/i);
  const baseFileName = derivedMatch ? derivedMatch[1] : fileName;
  const derivedKey = derivedMatch ? `archives/${id}/${fileName}` : null;
  const requestedStorageKey = `archives/${id}/${baseFileName}`;
  // Older direct uploads stored the same-origin media URL but lost the parallel
  // storageKey because the authorization response called it `key`. Accept that
  // exact URL as a repair path so existing broken cards begin working too.
  const requestedUrl = publicObjectUrl(requestedStorageKey);
  const item = db.getMediaItems(id).find((entry) => (
    entry.storageKey === requestedStorageKey || entry.url === requestedUrl ||
    entry.thumbnailStorageKey === requestedStorageKey || entry.thumbnailUrl === requestedUrl
  ));
  // Timeline attachments are intentionally not duplicated into the Vault with
  // a filename as their default caption. They still receive the same protected
  // object delivery path as Vault media.
  const referencedByArchiveContent =
    db.getTimelineEvents(id).some((entry) => entry.mediaUrl === requestedUrl) ||
    db.getMembers(id).some((entry) => entry.imageUrl === requestedUrl) ||
    db.getWallPosts(id).some((entry) => entry.imageUrl === requestedUrl);
  if (!item && !referencedByArchiveContent) return res.status(404).json({ error: 'Media not found.' });

  // Serve the derived preview/poster when the backfill wrote one; otherwise say
  // so plainly so the client can fall back to its own placeholder.
  let serveFileName = baseFileName;
  let serveKey = requestedStorageKey;
  if (derivedKey) {
    if (!(await objectExists(derivedKey))) return res.status(404).json({ error: 'Preview not found.' });
    serveFileName = fileName;
    serveKey = derivedKey;
  }
  try {
    // Public, deployed archives can use a stable Cloudflare media URL. The
    // Worker fetches this endpoint back with a shared origin header, so private
    // and draft authorization remains enforced here instead of at the CDN.
    const cdnUrl = publicMediaCdnUrl(archive, serveFileName, req.header('x-oncehere-cdn-origin'));
    if (cdnUrl) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('Referrer-Policy', 'no-referrer');
      return res.redirect(302, cdnUrl);
    }

    // CDN disabled, non-public archive, or trusted CDN-origin fetch: send the
    // client/Worker to a short-lived signed object-storage URL. The application
    // server transfers only this small redirect, never the image/video bytes.
    const isPublic = archive.visibility === 'public';
    // Optional, OFF unless MEDIA_LONG_CACHE=1 is set in the host environment.
    // When on, public archives get an hour-stable signed URL (valid for 2+ more
    // hours) so browsers can reuse downloaded media. Default behavior is unchanged.
    const longCache = isPublic && process.env.MEDIA_LONG_CACHE === '1';
    const downloadUrl = await createDownloadUrl(serveKey, { longLived: longCache });
    res.setHeader('Cache-Control', isPublic
      ? (longCache ? 'public, max-age=3600' : 'public, max-age=240')
      : 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.redirect(302, downloadUrl);
  } catch {
    return res.status(503).json({ error: 'Media is temporarily unavailable.' });
  }
});

apiRouter.post('/archives/:id/media', async (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  const archive = db.findById(id);

  if (!archive) return res.status(404).json({ error: 'Archive not found.' });
  if (archive.contributionMode !== 'open' && (auth.archiveId !== id || auth.role === 'none')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  let { url } = req.body;
  const { type, caption, altText, tags, albumId, notes, eventDate, isFeatured, position } = req.body;
  let fileSize = req.body.fileSize;
  let contentType = req.body.contentType;
  if (!url) return res.status(400).json({ error: 'Media URL or payload required.' });

  // Recover the object key from OnceHere's own media URL if a React state update
  // or older client omitted the parallel storageKey field.
  let storageKey = req.body.storageKey;
  if (!storageKey && typeof url === 'string') {
    const match = url.match(new RegExp(`^/api/archives/${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/media-object/([a-zA-Z0-9._-]+)$`));
    if (match) storageKey = `archives/${id}/${match[1]}`;
  }

  // Refuse old cached clients that try to put file bytes into JSON. The direct
  // signed-upload flow is the only supported path and never relays via Render.
  if (!storageKey && typeof url === 'string' && url.startsWith('data:')) {
    return res.status(410).json({
      error: 'This upload method is retired. Refresh the page and upload directly to storage.',
      directUploadRequired: true
    });
  }

  if (storageKey) {
    if (typeof storageKey !== 'string' || !storageKey.startsWith(`archives/${id}/`)) {
      return res.status(400).json({ error: 'Invalid media storage key.' });
    }
    const existingItem = db.getMediaItems(id).find((entry) => entry.storageKey === storageKey);
    if (existingItem) {
      // Registration is idempotent: retrying a timed-out response returns the
      // original tile rather than creating a duplicate record.
      return res.status(200).json({ success: true, item: existingItem, alreadyRegistered: true });
    }
    try {
      if (!Number.isSafeInteger(fileSize) || typeof contentType !== 'string') {
        const stored = await inspectObject(storageKey);
        fileSize = stored.ContentLength;
        contentType = stored.ContentType;
      }
      const kind = validateUpload(contentType, fileSize);
      if (kind !== (type === 'video' ? 'video' : 'image')) return res.status(400).json({ error: 'Media type does not match the uploaded file.' });
      await verifyObject(storageKey, contentType, fileSize);
      if (url !== publicObjectUrl(storageKey)) return res.status(400).json({ error: 'Invalid media URL.' });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Uploaded media could not be verified.' });
    }
  } else if (typeof url !== 'string' || url.startsWith('data:') || url.startsWith('blob:')) {
    return res.status(400).json({ error: 'The uploaded file reference was incomplete. Select the file again and retry.' });
  }

  const existingVaultItems = db.getMediaItems(id);
  const requestedVaultKind = type === 'video' ? 'video' : 'image';
  if (existingVaultItems.length >= R2_LIMITS.maxVaultAttachments) {
    return res.status(413).json({ error: `This archive already has the maximum of ${R2_LIMITS.maxVaultAttachments} Media Vault attachments.` });
  }
  if (requestedVaultKind === 'video' && vaultVideoCount(id) >= R2_LIMITS.maxVaultVideos) {
    return res.status(413).json({ error: `The Media Vault already has its maximum of ${R2_LIMITS.maxVaultVideos} videos.` });
  }
  if (requestedVaultKind === 'image') {
    const photoError = photoQuotaError(id, 1);
    if (photoError) return res.status(413).json({ error: photoError });
  }

  // Videos use a poster image; images may carry a small grid thumbnail. Without
  // one, images fall back to the full file as before.
  let thumbnailUrl = type === 'video' ? req.body.thumbnailUrl : (req.body.thumbnailUrl || url);
  let thumbnailStorageKey = type === 'video' ? req.body.thumbnailStorageKey : (req.body.thumbnailStorageKey || storageKey);
  if ((type === 'video' || thumbnailStorageKey !== storageKey) && (thumbnailUrl || thumbnailStorageKey)) {
    if (typeof thumbnailUrl !== 'string' || typeof thumbnailStorageKey !== 'string' ||
        !thumbnailStorageKey.startsWith(`archives/${id}/`) || thumbnailUrl !== publicObjectUrl(thumbnailStorageKey)) {
      return res.status(400).json({ error: 'Invalid video thumbnail reference.' });
    }
    try {
      const poster = await inspectObject(thumbnailStorageKey);
      validateUpload(String(poster.ContentType || ''), Number(poster.ContentLength || 0));
      if (!String(poster.ContentType || '').startsWith('image/')) throw new Error('Video thumbnail must be an image.');
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'Video thumbnail could not be verified.' });
    }
  }

  // Optional medium preview (photo) or poster frame (video). Validated the same
  // way as video thumbnails: it must be one of this archive's own objects.
  let previewUrl: string | undefined;
  let previewStorageKey: string | undefined;
  if (typeof req.body.previewUrl === 'string' && typeof req.body.previewStorageKey === 'string') {
    const key = req.body.previewStorageKey;
    if (!key.startsWith(`archives/${id}/`) || req.body.previewUrl !== publicObjectUrl(key)) {
      return res.status(400).json({ error: 'Invalid media preview reference.' });
    }
    previewUrl = req.body.previewUrl;
    previewStorageKey = key;
  }

  const item: MediaItem = {
    id: `med-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    archiveId: id,
    type: type === 'video' ? 'video' : 'image',
    url,
    thumbnailUrl,
    thumbnailStorageKey,
    previewUrl,
    previewStorageKey,
    caption: caption || '',
    altText: altText || caption || 'Archive memory photograph',
    tags: Array.isArray(tags) ? tags : [],
    notes: Array.isArray(notes) ? notes : [],
    albumId,
    eventDate,
    isFeatured: Boolean(isFeatured),
    position: typeof position === 'number' ? position : db.getMediaItems(id).length,
    storageKey,
    fileSize,
    contentType,
    createdAt: new Date().toISOString()
  };

  db.addMediaItem(id, item);

  // Log edit in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(id, {
    action: 'content_edit',
    actorRole: auth.role === 'owner' ? 'owner' : 'contributor',
    summary: `Uploaded ${item.type === 'video' ? 'Video' : 'Photo'} to Memory Vault`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.status(201).json({ success: true, item });
});

// Update media item details (caption, altText, tags, etc.)
apiRouter.patch('/archives/:id/media/:mediaId', (req: Request, res: Response) => {
  const { id, mediaId } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Permission denied.' });
  }

  const { caption, altText, tags, albumId, eventDate, isFeatured, position } = req.body;
  const updates = Object.fromEntries(Object.entries({
    caption, altText, tags, albumId, eventDate, isFeatured, position
  }).filter(([, value]) => value !== undefined));
  const updated = db.updateMediaItem(id, mediaId, updates);
  if (!updated) return res.status(404).json({ error: 'Media item not found.' });
  return res.json({ success: true, item: updated });
});

// Add a memory note/comment to a specific photograph or video in the vault
apiRouter.post('/archives/:id/media/:mediaId/notes', (req: Request, res: Response) => {
  const { id, mediaId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const { authorName, text } = req.body;

  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return res.status(400).json({ error: 'Note text is required.' });
  }

  const cleanAuthor = (authorName && typeof authorName === 'string' && authorName.trim()) ? authorName.trim() : 'Classmate';
  // Same limit as the Memory Wall note, taken from config so the counter in the
  // note box and the server can never disagree. Reject rather than silently cut.
  if (text.length > PLATFORM_CONFIG.limits.maxWallMessageLength) {
    return res.status(400).json({ error: `Note cannot exceed ${PLATFORM_CONFIG.limits.maxWallMessageLength} characters.` });
  }
  const cleanText = text.trim();

  const result = db.addMediaNote(targetId, mediaId, {
    authorName: cleanAuthor,
    text: cleanText
  });

  if (!result || !result.item) return res.status(404).json({ error: 'Media item not found.' });
  return res.status(201).json({ success: true, item: result.item, note: result.note });
});

// Delete a memory note from a photograph in the vault
apiRouter.delete('/archives/:id/media/:mediaId/notes/:noteId', (req: Request, res: Response) => {
  const { id, mediaId, noteId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const auth = getAuthContext(req);
  if (auth.archiveId !== targetId || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can remove photo notes.' });
  }
  const updated = db.deleteMediaNote(targetId, mediaId, noteId);
  if (!updated) return res.status(404).json({ error: 'Note or media item not found.' });
  return res.json({ success: true, item: updated });
});

apiRouter.delete('/archives/:id/media/:mediaId', async (req: Request, res: Response) => {
  const { id, mediaId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const auth = getAuthContext(req);
  if (auth.archiveId !== targetId || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can delete media.' });
  }

  const item = db.getMediaItems(targetId).find((entry) => entry.id === mediaId);
  if (!item) return res.status(404).json({ error: 'Media item not found.' });
  const beforeDelete = db.captureArchiveState(targetId);
  const success = db.deleteMediaItem(targetId, mediaId);
  if (!success) return res.status(404).json({ error: 'Media item not found.' });
  // Persist the metadata removal BEFORE destroying the stored object. If the
  // durable write fails, restore the metadata and keep the object - deleting
  // first would leave a permanent broken reference. Orphaned bytes from a
  // late object-delete failure are the acceptable direction (recoverable).
  // NOTE: returning >=400 bypasses the persistence wrapper, so the rollback
  // must happen here explicitly.
  if (item.storageKey && isR2Configured()) {
    try {
      await db.persistArchive(targetId);
    } catch (error) {
      console.error('Media delete aborted before object removal:', error);
      db.restoreArchiveState(targetId, beforeDelete);
      return res.status(503).json({ error: 'The change could not be saved to durable storage.' });
    }
    let objectCleanup: 'done' | 'partial' = 'done';
    try { await deleteObject(item.storageKey); } catch (error) { objectCleanup = 'partial'; console.error('Failed to remove R2 object:', error); }
    if (item.thumbnailStorageKey && item.thumbnailStorageKey !== item.storageKey) {
      try { await deleteObject(item.thumbnailStorageKey); } catch (error) { objectCleanup = 'partial'; console.error('Failed to remove video thumbnail:', error); }
    }
    // The archive change is already durably committed here. A cleanup failure
    // leaves recoverable orphan bytes - report it accurately; never imply the
    // delete itself failed or invite a blind retry of it.
    return res.json(objectCleanup === 'done'
      ? { success }
      : { success, warning: 'The media was removed from the archive, but its stored file could not be cleaned up. No action needed - this does not affect the archive.' });
  }
  return res.json({ success });
});

// ==========================================
// 8. MEMORY WALL
// ==========================================

apiRouter.get('/archives/:id/wall', (req: Request, res: Response) => {
  const { id } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const auth = getAuthContext(req);
  const isPrivileged = (auth.archiveId === targetId && (auth.role === 'owner' || auth.role === 'contributor'));
  const posts = db.getWallPosts(targetId, isPrivileged);
  return res.json({ posts });
});

apiRouter.post('/archives/:id/wall', (req: Request, res: Response) => {
  const { id } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  if (!archive) return res.status(404).json({ error: 'Archive not found.' });
  const targetId = archive.id;

  const { authorName, authorRole, text, cardStyle, imageUrl } = req.body;
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return res.status(400).json({ error: 'Note text cannot be empty.' });
  }

  if (text.length > PLATFORM_CONFIG.limits.maxWallMessageLength) {
    return res.status(400).json({ error: `Message cannot exceed ${PLATFORM_CONFIG.limits.maxWallMessageLength} characters.` });
  }
  if (imageUrl) {
    if (typeof imageUrl !== 'string') {
      return res.status(400).json({ error: 'Memory Note image reference is invalid.' });
    }
    if (isVideoMediaUrl(imageUrl)) {
      if (wallVideoCount(targetId) >= R2_LIMITS.maxWallVideos) {
        return res.status(413).json({ error: `This Memory Wall already has its maximum of ${R2_LIMITS.maxWallVideos} videos. You can still post a note with a photo or text only.` });
      }
    } else {
      if (db.getWallPosts(targetId, true).filter((entry) => Boolean(entry.imageUrl)).length >= R2_LIMITS.maxWallImageAttachments) {
        return res.status(413).json({ error: `This Memory Wall already has ${R2_LIMITS.maxWallImageAttachments} image attachments. You can still post a text-only Memory Note.` });
      }
      const wallPhotoError = photoQuotaError(targetId, 1);
      if (wallPhotoError) return res.status(413).json({ error: wallPhotoError });
    }
  }

  const post: WallPost = {
    id: `wp-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    archiveId: targetId,
    authorName: authorName ? authorName.trim() : 'Classmate',
    authorRole: authorRole ? authorRole.trim() : undefined,
    text: text.trim(),
    imageUrl: imageUrl ? imageUrl.trim() : undefined,
    ...previewFieldsFromBody(req.body, targetId),
    cardStyle: cardStyle || 'polaroid',
    isPinned: false,
    isApproved: true,
    isHidden: false,
    likesCount: 0,
    position: db.getWallPosts(targetId, true).length,
    createdAt: new Date().toISOString()
  };

  db.addWallPost(targetId, post);

  // Log edit in Access History
  const clientInfo = extractClientInfo(req);
  db.addAccessLog(targetId, {
    action: 'content_edit',
    actorRole: 'contributor',
    summary: `Posted Note to Memory Wall by "${post.authorName}"`,
    ipHint: clientInfo.ipHint,
    deviceInfo: clientInfo.device
  });

  return res.status(201).json({ success: true, post });
});

apiRouter.patch('/archives/:id/wall/:postId', (req: Request, res: Response) => {
  const { id, postId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const auth = getAuthContext(req);
  if (auth.archiveId !== targetId || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can moderate wall posts.' });
  }

  const { isHidden, isApproved, isPinned } = req.body;
  const updates: Partial<WallPost> = {};
  if (typeof isHidden === 'boolean') updates.isHidden = isHidden;
  if (typeof isApproved === 'boolean') updates.isApproved = isApproved;
  if (typeof isPinned === 'boolean') updates.isPinned = isPinned;

  const updated = db.updateWallPost(targetId, postId, updates);
  if (!updated) return res.status(404).json({ error: 'Post not found.' });
  return res.json({ success: true, post: updated });
});

apiRouter.post('/archives/:id/wall/:postId/like', (req: Request, res: Response) => {
  const { id, postId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const updated = db.likeWallPost(targetId, postId);
  if (!updated) return res.status(404).json({ error: 'Post not found.' });
  return res.json({ success: true, likesCount: updated.likesCount });
});

apiRouter.delete('/archives/:id/wall/:postId', (req: Request, res: Response) => {
  const { id, postId } = req.params;
  const archive = db.findById(id) || db.findBySlug(id);
  const targetId = archive ? archive.id : id;
  const auth = getAuthContext(req);
  if (auth.archiveId !== targetId || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can delete wall posts.' });
  }

  const success = db.deleteWallPost(targetId, postId);
  if (!success) return res.status(404).json({ error: 'Wall post not found.' });
  return res.json({ success });
});

// ==========================================
// 9. REVISION HISTORY & RESTORE
// ==========================================

apiRouter.get('/archives/:id/revisions', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  const archive = db.findById(id);
  if (!archive) {
    return res.status(404).json({ error: 'Archive not found.' });
  }

  if (auth.archiveId !== id || (auth.role !== 'owner' && auth.role !== 'contributor')) {
    return res.status(403).json({ error: 'Archive editor access required.' });
  }

  // Revision payloads can contain full section snapshots. The editor only
  // needs the metadata to render this list; returning the payload would make
  // every history view needlessly download the archive again.
  const revisions = db.getRevisions(id).map(({ snapshotData, ...revision }) => revision);
  return res.json({ revisions });
});

apiRouter.post('/archives/:id/revisions/:revId/restore', (req: Request, res: Response) => {
  const { id, revId } = req.params;
  const auth = getAuthContext(req);
  const archive = db.findById(id);
  if (!archive) {
    return res.status(404).json({ error: 'Archive not found.' });
  }

  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can restore revisions.' });
  }

  const success = db.restoreRevision(id, revId);
  if (!success) return res.status(404).json({ error: 'Revision not found.' });
  return res.json({ success });
});

// ==========================================
// 10. EXPORT DATA (JSON BUNDLE)
// ==========================================

apiRouter.get('/archives/:id/export', (req: Request, res: Response) => {
  const { id } = req.params;
  const auth = getAuthContext(req);
  if (auth.archiveId !== id || auth.role !== 'owner') {
    return res.status(403).json({ error: 'Only the archive owner can export archive data.' });
  }

  const archive = db.findById(id);
  if (!archive) return res.status(404).json({ error: 'Archive not found.' });

  const exportPayload = {
    version: '1.0',
    platform: PLATFORM_CONFIG.name,
    exportedAt: new Date().toISOString(),
    archive: sanitizeArchive(archive),
    sections: db.getSections(id),
    timeline: db.getTimelineEvents(id),
    members: db.getMembers(id),
    media: db.getMediaItems(id),
    wall: db.getWallPosts(id),
    albums: db.getAlbums(id)
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${archive.slug}-export.json"`);
  return res.send(JSON.stringify(exportPayload, null, 2));
});

// ==========================================
// 11. PRIVACY-SAFE ANALYTICS
// ==========================================

apiRouter.post('/analytics', (req: Request, res: Response) => {
  const { eventName, archiveId, metadata } = req.body || {};
  if (eventName === 'archive_share_action') {
    const channels = ['instagram_story', 'instagram_post', 'whatsapp', 'whatsapp_status', 'native', 'copy_link', 'other'] as const;
    const actions = ['opened', 'copied', 'downloaded', 'shared'] as const;
    if (typeof archiveId !== 'string' || !db.findById(archiveId)) {
      return res.status(400).json({ error: 'Valid archive is required.' });
    }
    if (!channels.includes(metadata?.channel) || !actions.includes(metadata?.action)) {
      return res.status(400).json({ error: 'Invalid share activity.' });
    }
    db.addShareActivity(archiveId, metadata.channel, metadata.action);
  }
  // Privacy safe logging - no sensitive strings recorded
  console.log(`[Analytics] Event: ${eventName} | Archive: ${archiveId || 'platform'} | Time: ${new Date().toISOString()}`);
  return res.json({ recorded: true });
});

// API consumers must always receive JSON. Without an explicit fallback,
// unknown API paths fall through to the SPA and return index.html with a 200.
apiRouter.use((_req: Request, res: Response) => {
  return res.status(404).json({ error: 'API route not found.' });
});

// Keep infrastructure and parsing details out of responses. This also catches
// malformed percent-encoded route segments and durable-storage load failures.
apiRouter.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('API request failed:', error);
  if (res.headersSent) return;

  if (error instanceof URIError) {
    res.status(400).json({ error: 'The request address is invalid.' });
    return;
  }

  const storageUnavailable = error instanceof Error
    && /archive data|durable storage|supabase|storage unavailable/i.test(error.message);
  res.status(storageUnavailable ? 503 : 500).json({
    error: storageUnavailable
      ? 'Archive storage is temporarily unavailable. Please retry.'
      : 'Unexpected server error. Please retry.'
  });
});
