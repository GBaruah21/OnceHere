import { describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { archiveVideoCount, enforceArchiveVideoLimit } from '../server/videoPolicy';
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

function seedVideos(archiveId: string, vaultCount: number, journeyCount: number) {
  db.mediaItems.set(archiveId, Array.from({ length: vaultCount }, (_, index) => ({
    id: `v${index + 1}`, archiveId, type: 'video', url: `vault-${index + 1}.mp4`, caption: '', altText: '',
    tags: [], notes: [], position: index, createdAt: new Date().toISOString()
  }) as any));
  db.timelineEvents.set(archiveId, Array.from({ length: journeyCount }, (_, index) => ({
    id: `t${index + 1}`, archiveId, title: `M${index + 1}`, description: 'milestone', yearLabel: '2025',
    mediaUrl: `journey-${index + 1}.mp4`, tags: [], position: index, isDraft: false, createdAt: new Date().toISOString()
  }) as any));
}

function cleanup(archiveId: string) {
  db.mediaItems.delete(archiveId);
  db.timelineEvents.delete(archiveId);
}

describe('archive-wide video policy', () => {
  it('rejects a new video once the archive-wide allowance is used up, while allowing non-video uploads', () => {
    const archiveId = `video-policy-${Date.now()}`;
    // Fill the archive to its archive-wide allowance using the section allowances.
    seedVideos(archiveId, R2_LIMITS.maxVaultVideos, R2_LIMITS.maxTimelineVideos);
    expect(archiveVideoCount(archiveId)).toBe(R2_LIMITS.maxArchiveVideos);

    const { res, state } = mockResponse();
    let nextCalled = false;
    const request = {
      method: 'POST',
      originalUrl: `/api/archives/${archiveId}/media/upload-url`,
      url: `/api/archives/${archiveId}/media/upload-url`,
      body: { purpose: 'vault', contentType: 'video/mp4' }
    } as Request;
    enforceArchiveVideoLimit(request, res, (() => { nextCalled = true; }) as NextFunction);

    expect(nextCalled).toBe(false);
    expect(state.status).toBe(413);
    expect(String((state.body as any).error)).toContain(`maximum of ${R2_LIMITS.maxArchiveVideos} videos`);

    const imageResponse = mockResponse();
    nextCalled = false;
    enforceArchiveVideoLimit({ ...request, body: { purpose: 'vault', contentType: 'image/jpeg' } } as Request, imageResponse.res, (() => { nextCalled = true; }) as NextFunction);
    expect(nextCalled).toBe(true);

    cleanup(archiveId);
  });

  it('allows one more video while the archive is still under its allowance', () => {
    const archiveId = `video-policy-under-${Date.now()}`;
    seedVideos(archiveId, R2_LIMITS.maxVaultVideos, R2_LIMITS.maxTimelineVideos - 1);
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
