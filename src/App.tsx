import React, { Suspense, lazy, useState, useEffect } from 'react';
import { resolveTenantContext } from './lib/tenant';
import { Archive, Section, TimelineEvent, Member, MediaItem, WallPost, Album, ThemeId, ArchiveType } from './types';
import { PlatformNavbar } from './components/PlatformNavbar';
import { HeroSection } from './components/landing/HeroSection';
import { UseCasesSection } from './components/landing/UseCasesSection';
import { ThemesSection } from './components/landing/ThemesSection';
import { FeaturesSection } from './components/landing/FeaturesSection';
import { HowItWorksSection } from './components/landing/HowItWorksSection';
import { LimitsSection } from './components/landing/LimitsSection';
import { ExploreArchivesSection } from './components/landing/ExploreArchivesSection';
import { LandingTextureOverlay } from './components/common/LandingTextureOverlay';
import { AttributionFooter } from './components/AttributionFooter';
import { SessionStorage } from './lib/security';
import { AlertCircle, Lock, ArrowLeft, RefreshCw } from 'lucide-react';

const ArchiveEditor = lazy(() => import('./components/editor/ArchiveEditor').then((module) => ({ default: module.ArchiveEditor })));
const ArchivePublicView = lazy(() => import('./components/archive/ArchivePublicView').then((module) => ({ default: module.ArchivePublicView })));
const CreateArchiveFlow = lazy(() => import('./components/creation/CreateArchiveFlow').then((module) => ({ default: module.CreateArchiveFlow })));
const DemoSelectorModal = lazy(() => import('./components/common/DemoSelectorModal').then((module) => ({ default: module.DemoSelectorModal })));
const KeyAccessModal = lazy(() => import('./components/common/KeyAccessModal').then((module) => ({ default: module.KeyAccessModal })));
const OwnerTools = lazy(() => import('./components/owner/OwnerTools').then((module) => ({ default: module.OwnerTools })));

export default function App() {
  // Platform navigation & routing state
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);
  const [tenantContext, setTenantContext] = useState(() =>
    resolveTenantContext(window.location.pathname, window.location.hostname)
  );

  // Platform data
  const [allArchives, setAllArchives] = useState<Archive[]>([]);
  const [loadingArchives, setLoadingArchives] = useState(true);
  const [archivesError, setArchivesError] = useState<string | null>(null);
  const [platformAdminKey, setPlatformAdminKey] = useState('');
  const isPlatformAdminMode = new URLSearchParams(window.location.search).get('owner') === '1';

  // Active Loaded Archive & Sub-entities (for workspace or public view)
  const [activeArchiveData, setActiveArchiveData] = useState<{
    archive: Archive;
    sections: Section[];
    timeline: TimelineEvent[];
    members: Member[];
    media: MediaItem[];
    wall: WallPost[];
    albums: Album[];
  } | null>(null);
  const [loadingActiveArchive, setLoadingActiveArchive] = useState(false);
  const [activeArchiveError, setActiveArchiveError] = useState<string | null>(null);
  const [activeArchiveLoadAttempt, setActiveArchiveLoadAttempt] = useState(0);

  // Creation Wizard Modal State
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [isKeyAccessModalOpen, setIsKeyAccessModalOpen] = useState(false);
  const [creationInitialType, setCreationInitialType] = useState<ArchiveType>('school');
  const [creationInitialTheme, setCreationInitialTheme] = useState<ThemeId>('midnight-cinema');

  // Private Archive PIN Prompt
  const [viewerPin, setViewerPin] = useState('');
  const [viewerPinError, setViewerPinError] = useState<string | null>(null);
  const [isViewerUnlocked, setIsViewerUnlocked] = useState(false);

  // Listen to browser popstate (back/forward) and URL parameters
  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname;
      setCurrentPath(path);
      setTenantContext(resolveTenantContext(path, window.location.hostname));
    };
    window.addEventListener('popstate', handlePopState);

    // Auto-open create flow if redirected from an archive with ?create=true
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('create') === 'true') {
      setIsCreateModalOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    }

    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // The admin page is intentionally unlinked. The key is never stored in the
  // browser; it is kept only in memory for this one management session.
  useEffect(() => {
    if (!isPlatformAdminMode) return;
    const key = window.prompt('Enter the private OnceHere owner key:');
    if (key) setPlatformAdminKey(key);
  }, [isPlatformAdminMode]);

  // Fetch all public archives for exploration
  const fetchArchives = async () => {
    try {
      setLoadingArchives(true);
      setArchivesError(null);
      const res = await fetch('/api/archives');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load the archive list.');
      setAllArchives(data.archives || []);
    } catch (err) {
      console.error('Failed to fetch archives:', err);
      setArchivesError(err instanceof Error ? err.message : 'Could not load the archive list.');
    } finally {
      setLoadingArchives(false);
    }
  };

  useEffect(() => {
    // The Explore list is needed only on the platform landing page. Archive and
    // editor routes already fetch their own tenant, so avoid a second API call.
    if (tenantContext.type === 'platform') void fetchArchives();
  }, [tenantContext.type]);

  // Fetch full details when entering an archive or workspace
  useEffect(() => {
    async function loadArchive() {
      if (tenantContext.type === 'platform') {
        setActiveArchiveData(null);
        return;
      }

      try {
        setLoadingActiveArchive(true);
        setActiveArchiveError(null);

        let endpoint = '';
        let headers: Record<string, string> = {};

        if (tenantContext.type === 'workspace') {
          endpoint = `/api/archives/by-workspace/${tenantContext.workspaceSlug}`;
          const workspaceToken = SessionStorage.getWorkspaceToken(tenantContext.workspaceSlug);
          if (workspaceToken) headers.Authorization = `Bearer ${workspaceToken}`;
        } else if (tenantContext.type === 'archive') {
          endpoint = `/api/archives/by-slug/${tenantContext.slug}`;
          const viewerToken = SessionStorage.getViewerToken(tenantContext.slug);
          if (viewerToken) headers.Authorization = `Bearer ${viewerToken}`;
        }

        // A mutation from this device moments ago means the shared anonymous
        // cache (public, max-age=30) can still hold the pre-mutation payload.
        // Bypass it once so the person who just saved/deleted sees server truth.
        const slugForMarker = tenantContext.type === 'archive' ? tenantContext.slug : tenantContext.workspaceSlug;
        const markerKey = `archive_mutated_${slugForMarker}`;
        const mutatedAt = Number(localStorage.getItem(markerKey) || 0);
        const bypassCache = Date.now() - mutatedAt < 2 * 60 * 1000;

        const res = await fetch(endpoint, { headers, cache: bypassCache ? 'no-store' : 'default' });
        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.error || 'Archive not found or unavailable.');
        }

        // Image/video elements cannot send the bearer token used by fetch. Set a
        // secure HTTP-only session cookie before rendering protected media so the
        // browser can request the exact uploaded object instead of its fallback.
        if (headers.Authorization && data.archive?.id) {
          const cookieResponse = await fetch(`/api/archives/${data.archive.id}/auth/session-cookie`, {
            method: 'POST',
            headers: { Authorization: headers.Authorization }
          });
          if (!cookieResponse.ok) throw new Error('Unable to authorize archive media. Please reload and try again.');
        }

        setActiveArchiveData({
          archive: data.archive,
          sections: data.sections || [],
          timeline: data.timeline || [],
          members: data.members || [],
          media: data.media || [],
          wall: data.wall || [],
          albums: data.albums || []
        });
      } catch (err: any) {
        setActiveArchiveError(err.message || 'Failed to load archive.');
      } finally {
        setLoadingActiveArchive(false);
      }
    }

    loadArchive();
  }, [tenantContext, activeArchiveLoadAttempt]);

  // Navigate helper
  const navigateTo = (path: string) => {
    window.history.pushState({}, '', path);
    setCurrentPath(path);
    setTenantContext(resolveTenantContext(path, window.location.hostname));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Handler when an archive is created from wizard
  const handleArchiveCreated = (archive: Archive, workspaceSlug: string, ownerToken: string) => {
    if (ownerToken) {
      SessionStorage.setOwnerToken(archive.id, ownerToken);
      SessionStorage.setWorkspaceToken(workspaceSlug, ownerToken);
    }
    setIsCreateModalOpen(false);
    navigateTo(`/workspace/${workspaceSlug}`);
  };

  // Open creation wizard with pre-selected options
  const handleOpenCreateWithType = (type: ArchiveType) => {
    setCreationInitialType(type);
    setIsCreateModalOpen(true);
  };

  const handleOpenCreateWithTheme = (themeId: ThemeId) => {
    setCreationInitialTheme(themeId);
    setIsCreateModalOpen(true);
  };

  const handlePlatformArchiveDelete = async (archive: Archive) => {
    if (!platformAdminKey) return;
    const approved = window.confirm(`Delete "${archive.title}" permanently from the public platform? This cannot be undone.`);
    if (!approved) return;

    try {
      const response = await fetch(`/api/admin/archives/${archive.id}`, {
        method: 'DELETE',
        headers: { 'x-platform-admin-key': platformAdminKey }
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to delete archive.');
      await fetchArchives();
    } catch (error: any) {
      window.alert(error.message || 'Unable to delete archive.');
    }
  };

  // 1. WORKSPACE STUDIO MODE
  if (tenantContext.type === 'workspace') {
    if (loadingActiveArchive) {
      return (
        <div className="h-screen w-full bg-neutral-950 flex flex-col items-center justify-center text-neutral-300 space-y-4">
          <div className="w-10 h-10 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
          <div className="text-sm font-medium font-serif text-white">Loading Studio Workspace...</div>
        </div>
      );
    }

    if (activeArchiveError || !activeArchiveData) {
      return (
        <div className="h-screen w-full bg-neutral-950 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 max-w-md">
            <AlertCircle className="w-8 h-8 mx-auto mb-2 text-rose-400" />
            <h3 className="font-bold text-base text-white">Could not open this workspace</h3>
            <p className="text-xs mt-1 opacity-80">{activeArchiveError || 'This workspace may have expired or been moved.'}</p>
            <p className="text-xs mt-2 text-neutral-300">Retry first. If the connection or session still fails, refresh the page.</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => setActiveArchiveLoadAttempt((attempt) => attempt + 1)} className="min-h-11 px-5 py-2.5 rounded-xl bg-amber-400 text-neutral-950 text-xs font-bold hover:brightness-110 inline-flex items-center gap-2">
              <RefreshCw className="w-4 h-4" /> Retry
            </button>
            <button
              onClick={() => {
                navigateTo('/');
                setIsKeyAccessModalOpen(true);
              }}
              className="min-h-11 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white transition-colors inline-flex items-center gap-2"
            >
              <Lock className="w-4 h-4" /> Recover owner access
            </button>
            <button onClick={() => window.location.reload()} className="min-h-11 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white transition-colors">Refresh page</button>
            <button onClick={() => navigateTo('/')} className="min-h-11 px-5 py-2.5 rounded-xl border border-white/10 hover:bg-white/10 text-xs font-semibold text-neutral-300 transition-colors">Return to platform</button>
          </div>
        </div>
      );
    }

    const ownerToken = SessionStorage.getOwnerToken(activeArchiveData.archive.id)
      || SessionStorage.getWorkspaceToken(tenantContext.workspaceSlug)
      || undefined;

    return (
      <Suspense fallback={<div className="h-screen w-full bg-neutral-950 flex items-center justify-center text-sm text-neutral-300">Opening the studio…</div>}>
      <ArchiveEditor
        initialArchive={activeArchiveData.archive}
        initialSections={activeArchiveData.sections}
        initialTimeline={activeArchiveData.timeline}
        initialMembers={activeArchiveData.members}
        initialMedia={activeArchiveData.media}
        initialWall={activeArchiveData.wall}
        initialAlbums={activeArchiveData.albums}
        ownerToken={ownerToken}
        onExitToPlatform={() => navigateTo('/')}
      />
      </Suspense>
    );
  }

  // 2. PUBLIC ARCHIVE VIEW MODE
  if (tenantContext.type === 'archive') {
    if (loadingActiveArchive) {
      return (
        <div className="h-screen w-full bg-neutral-950 flex flex-col items-center justify-center text-neutral-300 space-y-4">
          <div className="w-10 h-10 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
          <div className="text-sm font-medium font-serif text-white">Opening Memory Archive...</div>
        </div>
      );
    }

    if (activeArchiveError || !activeArchiveData) {
      return (
        <div className="h-screen w-full bg-neutral-950 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <div className="p-4 rounded-2xl bg-white/5 border border-white/10 text-neutral-300 max-w-md">
            <h3 className="font-bold text-base text-white">Could not open this archive</h3>
            <p className="text-xs mt-1 text-neutral-400">
              {activeArchiveError || <>The archive at <strong>/s/{tenantContext.slug}</strong> does not exist or has not been deployed yet.</>}
            </p>
            <p className="text-xs mt-2 text-neutral-300">Retry first. If it still does not open, refresh the page.</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <button onClick={() => setActiveArchiveLoadAttempt((attempt) => attempt + 1)} className="min-h-11 px-5 py-2.5 rounded-xl bg-amber-400 text-neutral-950 text-xs font-bold hover:brightness-110 inline-flex items-center gap-2"><RefreshCw className="w-4 h-4" /> Retry</button>
            <button onClick={() => window.location.reload()} className="min-h-11 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white">Refresh page</button>
            <button onClick={() => navigateTo('/')} className="min-h-11 px-5 py-2.5 rounded-xl border border-white/10 hover:bg-white/10 text-xs font-semibold text-neutral-300">Explore other archives</button>
          </div>
        </div>
      );
    }

    // Check if private archive requires PIN
    if (activeArchiveData.archive.visibility === 'private' && !isViewerUnlocked) {
      return (
        <div className="min-h-[100dvh] w-full bg-neutral-950 flex flex-col items-center justify-center p-4 sm:p-6 text-center space-y-6">
          <div className="w-full max-w-sm p-5 sm:p-8 rounded-3xl bg-neutral-900 border border-white/15 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-bold font-serif text-white">{activeArchiveData.archive.title}</h2>
              <p className="text-xs text-neutral-400 mt-1">This archive is protected. Enter the access PIN to view.</p>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const cleanPin = viewerPin.replace(/\D/g, '');
                if (cleanPin.length !== 4 && cleanPin.length !== 6) {
                  setViewerPinError('Enter the 4 or 6 digit viewer PIN.');
                  return;
                }
                try {
                  setViewerPinError(null);
                  const unlockResponse = await fetch(`/api/archives/${activeArchiveData.archive.id}/auth/viewer-pin`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pin: cleanPin })
                  });
                  const unlockData = await unlockResponse.json();
                  if (!unlockResponse.ok || !unlockData.token) throw new Error(unlockData.error || 'Unable to unlock archive.');
                  SessionStorage.setViewerToken(tenantContext.slug, unlockData.token);
                  const archiveResponse = await fetch(`/api/archives/by-slug/${tenantContext.slug}`, {
                    headers: { Authorization: `Bearer ${unlockData.token}` }
                  });
                  const archiveData = await archiveResponse.json();
                  if (!archiveResponse.ok || archiveData.locked) throw new Error(archiveData.error || 'Unable to open archive.');
                  const cookieResponse = await fetch(`/api/archives/${archiveData.archive.id}/auth/session-cookie`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${unlockData.token}` }
                  });
                  if (!cookieResponse.ok) throw new Error('Unable to authorize archive media. Please try again.');
                  setActiveArchiveData({
                    archive: archiveData.archive,
                    sections: archiveData.sections || [],
                    timeline: archiveData.timeline || [],
                    members: archiveData.members || [],
                    media: archiveData.media || [],
                    wall: archiveData.wall || [],
                    albums: archiveData.albums || []
                  });
                  setIsViewerUnlocked(true);
                } catch (error: any) {
                  setViewerPinError(error.message || 'That viewer PIN could not be verified.');
                }
              }}
              className="space-y-3"
            >
              <input
                type="password"
                value={viewerPin}
                onChange={(e) => setViewerPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter PIN"
                maxLength={6}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                className="w-full min-h-12 px-4 py-2.5 rounded-xl bg-neutral-950 border border-white/15 text-center text-base font-mono tracking-widest text-white focus:outline-none focus:border-amber-400"
              />

              {viewerPinError && <p className="text-xs text-rose-400">{viewerPinError}</p>}

              <button
                type="submit"
                className="w-full min-h-12 py-2.5 rounded-xl bg-amber-400 text-neutral-950 text-sm font-semibold hover:brightness-110 shadow-md"
              >
                Unlock Archive
              </button>
            </form>
          </div>

          <button
            onClick={() => navigateTo('/')}
            className="text-xs text-neutral-400 hover:text-white flex items-center gap-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Platform</span>
          </button>
        </div>
      );
    }

    const currentOwnerToken = activeArchiveData ? (SessionStorage.getOwnerToken(activeArchiveData.archive.id) || undefined) : undefined;

    return (
      <Suspense fallback={<div className="h-screen w-full bg-neutral-950 flex items-center justify-center text-sm text-neutral-300">Opening the archive…</div>}>
      <ArchivePublicView
        archive={activeArchiveData.archive}
        sections={activeArchiveData.sections}
        timeline={activeArchiveData.timeline}
        members={activeArchiveData.members}
        media={activeArchiveData.media}
        wall={activeArchiveData.wall}
        albums={activeArchiveData.albums}
        ownerToken={currentOwnerToken}
        onBackToPlatform={() => navigateTo('/')}
        onCreateOwnArchive={() => {
          navigateTo('/');
          setIsCreateModalOpen(true);
        }}
      />
      </Suspense>
    );
  }

  // 3. MAIN ONCEHERE PLATFORM LANDING PAGE
  if (isPlatformAdminMode) {
    if (platformAdminKey) {
      return <Suspense fallback={null}><OwnerTools ownerKey={platformAdminKey} onClose={() => { window.location.href = '/'; }} /></Suspense>;
    }
    return <div className="min-h-screen bg-neutral-950 text-white flex items-center justify-center p-6 text-center"><div><h1 className="font-serif text-2xl font-bold">Owner access locked</h1><p className="text-sm text-neutral-400 mt-2">Reload this private page and enter the correct owner key.</p></div></div>;
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col justify-between selection:bg-amber-400 selection:text-neutral-950">
      
      {/* Platform Navigation */}
      <PlatformNavbar
        onCreateClick={() => setIsCreateModalOpen(true)}
        onExploreClick={() => {
          const el = document.getElementById('explore');
          if (el) el.scrollIntoView({ behavior: 'smooth' });
        }}
        onViewDemoClick={() => {
          setIsDemoModalOpen(true);
        }}
        onKeyAccessClick={() => {
          setIsKeyAccessModalOpen(true);
        }}
      />

      {archivesError && (
        <div role="alert" aria-live="assertive" className="sticky top-0 z-40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-rose-400/30 bg-rose-950/95 px-4 sm:px-6 py-3 text-sm text-rose-100 shadow-xl">
          <div>
            <span className="font-bold">Archive list did not load.</span>{' '}
            {archivesError} Retry now. If it fails again, refresh the page.
          </div>
          <div className="flex gap-2 shrink-0">
            <button type="button" onClick={() => void fetchArchives()} disabled={loadingArchives} className="min-h-11 rounded-xl bg-amber-400 px-4 font-bold text-neutral-950 hover:brightness-110 disabled:opacity-50 inline-flex items-center gap-2">
              <RefreshCw className={`w-4 h-4 ${loadingArchives ? 'animate-spin' : ''}`} /> Retry
            </button>
            <button type="button" onClick={() => window.location.reload()} className="min-h-11 rounded-xl border border-white/20 px-4 font-semibold text-white hover:bg-white/10">Refresh page</button>
          </div>
        </div>
      )}

      {/* Main Landing Sections */}
      <main className="relative flex-grow">
        <LandingTextureOverlay />
        
        {/* Hero with interactive mini-preview */}
        <HeroSection
          onCreateClick={() => setIsCreateModalOpen(true)}
          onViewDemoClick={() => {
            setIsDemoModalOpen(true);
          }}
        />

        {/* Use Cases (Schools, Colleges, Teams, Trips, Reunions) */}
        <UseCasesSection onSelectType={handleOpenCreateWithType} />

        {/* 5 Distinct Aesthetic Themes Showcase */}
        <ThemesSection onSelectThemeForCreation={handleOpenCreateWithTheme} />

        {/* Features & Architecture Grid */}
        <FeaturesSection />
        <LimitsSection />

        {/* How It Works (3 clear steps with draft workflow highlight) */}
        <HowItWorksSection onCreateClick={() => setIsCreateModalOpen(true)} />

        {/* Explore Live Sample Archives */}
        <ExploreArchivesSection
          archives={allArchives}
          onSelectArchive={(arch) => {
            if (arch.deploymentStatus === 'deployed' && arch.slug) {
              navigateTo(`/s/${arch.slug}`);
            } else if (arch.workspaceSlug) {
              navigateTo(`/workspace/${arch.workspaceSlug}`);
            }
          }}
          onCreateClick={() => setIsCreateModalOpen(true)}
          isPlatformAdmin={Boolean(platformAdminKey)}
          onDeleteArchive={handlePlatformArchiveDelete}
        />

      </main>

      {/* Home footer drops the "Created with" prefix; archive pages keep the full credit. */}
      <AttributionFooter showCreatedWith={false} />

      {/* 5-Step Archive Creation Flow Wizard */}
      <Suspense fallback={null}><CreateArchiveFlow
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onArchiveCreated={handleArchiveCreated}
        initialType={creationInitialType}
        initialTheme={creationInitialTheme}
      /></Suspense>

      {/* Interactive Demo Archive Selector Modal */}
      <Suspense fallback={null}><DemoSelectorModal
        isOpen={isDemoModalOpen}
        onClose={() => setIsDemoModalOpen(false)}
        onSelectDemo={(slug) => {
          navigateTo(`/s/${slug}`);
        }}
      /></Suspense>

      {/* Key Access & PIN Recovery Modal */}
      <Suspense fallback={null}><KeyAccessModal
        isOpen={isKeyAccessModalOpen}
        onClose={() => setIsKeyAccessModalOpen(false)}
        onSuccess={(archive, workspaceSlug, token) => {
          if (archive && token) {
            SessionStorage.setOwnerToken(archive.id, token);
            SessionStorage.setWorkspaceToken(workspaceSlug, token);
          }
          navigateTo(`/workspace/${workspaceSlug}`);
        }}
      /></Suspense>

    </div>
  );
}
