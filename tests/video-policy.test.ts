import { describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { archiveVideoCount, enforceArchiveVideoLimit, vaultJourneyVideoCount } from '../server/videoPolicy';
import { db } from '../server/db';
import { R2_LIMITS } from '../server/r2';

function mockResponse() {
  const state: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) { state.status = code; return this; },
    json(body: unknown) { state.body = body; return this; }
  } as unknown as Response;
  return { res, state };
}

function seedVideos(archiveId: string, vaultCount: number, journeyCount: number, wallVideoCount = 0) {
  db.mediaItems.set(archiveId, Array.from({ length: vaultCount }, (_, index) => ({
    id: `v${index + 1}`, archiveId, type: 'video', url: `vault-${index + 1}.mp4`, caption: '', altText: '',
    tags: [], notes: [], position: index, createdAt: new Date().toISOString()
  }) as any));
  db.timelineEvents.set(archiveId, Array.from({ length: journeyCount }, (_, index) => ({
    id: `t${index + 1}`, archiveId, title: `M${index + 1}`, description: 'milestone', yearLabel: '2025',
    mediaUrl: `journey-${index + 1}.mp4`, tags: [], position: index, isDraft: false, createdAt: new Date().toISOString()
  }) as any));
  db.wallPosts.set(archiveId, Array.from({ length: wallVideoCount }, (_, index) => ({
    id: `w${index + 1}`, archiveId, authorName: 'A', text: `note ${index + 1}`, imageUrl: `note-${index + 1}.mp4`,
    cardStyle: 'polaroid', isPinned: false, isApproved: true, isHidden: false, likesCount: 0,
    position: index, createdAt: new Date().toISOString()
  }) as any));
}

function cleanup(archiveId: string) {
  db.mediaItems.delete(archiveId);
  db.timelineEvents.delete(archiveId);
  db.wallPosts.delete(archiveId);
}

describe('archive-wide video policy', () => {
  it('rejects a new video once the archive-wide allowance is used up, while allowing non-video uploads', () => {
    const archiveId = `video-policy-${Date.now()}`;
    // Fill the archive to its archive-wide allowance using the section allowances.
    seedVideos(archiveId, R2_LIMITS.maxVaultJourneyVideos, 0, R2_LIMITS.maxWallVideos);
    expect(archiveVideoCount(archiveId)).toBe(R2_LIMITS.maxArchiveVideos);

    const { res, state } = mockResponse();
    let nextCalled = false;
    const request = {
      method: 'POST',
      originalUrl: `/api/archives/${archiveId}/wall`,
      url: `/api/archives/${archiveId}/wall`,
      body: { text: 'a video memory note', imageUrl: 'https://example.test/note-video.mp4' }
    } as Request;
    enforceArchiveVideoLimit(request, res, (() => { nextCalled = true; }) as NextFunction);

    expect(nextCalled).toBe(false);
    expect(state.status).toBe(413);
    expect(String((state.body as any).error)).toContain(`maximum of ${R2_LIMITS.maxArchiveVideos} videos`);

    const imageResponse = mockResponse();
    nextCalled = false;
    enforceArchiveVideoLimit({ ...request, body: { text: 'a photo memory note', imageUrl: 'https://example.test/note.jpg' } } as Request, imageResponse.res, (() => { nextCalled = true; }) as NextFunction);
    expect(nextCalled).toBe(true);

    cleanup(archiveId);
  });

  it('counts Memory Note videos toward the archive-wide video total', () => {
    const archiveId = `video-policy-wall-${Date.now()}`;
    seedVideos(archiveId, 20, 10, R2_LIMITS.maxWallVideos - 1);
    expect(archiveVideoCount(archiveId)).toBe(R2_LIMITS.maxArchiveVideos - 1);
    db.wallPosts.set(archiveId, [
      ...(db.wallPosts.get(archiveId) || []),
      { id: 'w-last', archiveId, authorName: 'A', text: 'last note', imageUrl: 'https://example.test/last.mp4',
        cardStyle: 'polaroid', isPinned: false, isApproved: true, isHidden: false, likesCount: 0,
        position: 99, createdAt: new Date().toISOString() } as any
    ]);
    expect(archiveVideoCount(archiveId)).toBe(R2_LIMITS.maxArchiveVideos);

    const { res, state } = mockResponse();
    let nextCalled = false;
    enforceArchiveVideoLimit({
      method: 'POST',
      originalUrl: `/api/archives/${archiveId}/wall`,
      url: `/api/archives/${archiveId}/wall`,
      body: { text: 'one more video note', imageUrl: 'https://example.test/another.mp4' }
    } as Request, res, (() => { nextCalled = true; }) as NextFunction);

    expect(nextCalled).toBe(false);
    expect(state.status).toBe(413);
    expect(String((state.body as any).error)).toContain(`maximum of ${R2_LIMITS.maxArchiveVideos} videos`);

    db.wallPosts.delete(archiveId);
    cleanup(archiveId);
  });

  it('caps Media Vault plus Journey together at 30, leaving Memory Notes their own 10', () => {
    const archiveId = `video-policy-shared-${Date.now()}`;
    seedVideos(archiveId, R2_LIMITS.maxVaultJourneyVideos, 0, 0);
    expect(vaultJourneyVideoCount(archiveId)).toBe(R2_LIMITS.maxVaultJourneyVideos);

    const { res, state } = mockResponse();
    let nextCalled = false;
    enforceArchiveVideoLimit({
      method: 'POST',
      originalUrl: `/api/archives/${archiveId}/timeline`,
      url: `/api/archives/${archiveId}/timeline`,
      body: { mediaUrl: 'https://example.test/journey-video.mp4' }
    } as Request, res, (() => { nextCalled = true; }) as NextFunction);

    expect(nextCalled).toBe(false);
    expect(state.status).toBe(413);
    expect(String((state.body as any).error)).toContain(`maximum of ${R2_LIMITS.maxVaultJourneyVideos} videos across Media Vault and Journey`);

    cleanup(archiveId);
  });

  it('allows one more video while the archive is still under its allowance', () => {
    const archiveId = `video-policy-under-${Date.now()}`;
    seedVideos(archiveId, R2_LIMITS.maxVaultJourneyVideos - 1, 0, R2_LIMITS.maxWallVideos);
    expect(archiveVideoCount(archiveId)).toBe(R2_LIMITS.maxArchiveVideos - 1);

    const { res } = mockResponse();
    let nextCalled = false;
    enforceArchiveVideoLimit({
      method: 'POST',
      originalUrl: `/api/archives/${archiveId}/timeline`,
      url: `/api/archives/${archiveId}/timeline`,
      body: { mediaUrl: 'https://example.test/one-more.mp4' }
    } as Request, res, (() => { nextCalled = true; }) as NextFunction);
    expect(nextCalled).toBe(true);

    cleanup(archiveId);
  });
});
