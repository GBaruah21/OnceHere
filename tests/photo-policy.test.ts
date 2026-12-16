import { describe, expect, it } from 'vitest';
import { archivePhotoCount, photoQuotaError } from '../server/photoPolicy';
import { db } from '../server/db';
import { R2_LIMITS } from '../server/r2';

function seed(archiveId: string, vaultPhotos: number, journeyPhotos: number, wallPhotos: number, portraits: number) {
  db.mediaItems.set(archiveId, Array.from({ length: vaultPhotos }, (_, index) => ({
    id: `p${index}`, archiveId, type: 'image', url: `vault-${index}.jpg`, caption: '', altText: '',
    tags: [], notes: [], position: index, createdAt: new Date().toISOString()
  }) as any));
  db.timelineEvents.set(archiveId, Array.from({ length: journeyPhotos }, (_, index) => ({
    id: `t${index}`, archiveId, title: `M${index}`, description: 'milestone', yearLabel: '2026',
    mediaUrl: `journey-${index}.jpg`, tags: [], position: index, isDraft: false, createdAt: new Date().toISOString()
  }) as any));
  db.wallPosts.set(archiveId, Array.from({ length: wallPhotos }, (_, index) => ({
    id: `w${index}`, archiveId, authorName: 'A', text: `note ${index}`, imageUrl: `wall-${index}.jpg`,
    cardStyle: 'polaroid', isPinned: false, isApproved: true, isHidden: false, likesCount: 0,
    position: index, createdAt: new Date().toISOString()
  }) as any));
  db.members.set(archiveId, Array.from({ length: portraits }, (_, index) => ({
    id: `m${index}`, archiveId, name: `Person ${index}`, imageUrl: `portrait-${index}.jpg`, tags: [],
    position: index, createdAt: new Date().toISOString()
  }) as any));
}

function cleanup(archiveId: string) {
  db.mediaItems.delete(archiveId);
  db.timelineEvents.delete(archiveId);
  db.wallPosts.delete(archiveId);
  db.members.delete(archiveId);
}

describe('archive-wide photo allowance', () => {
  it('counts Vault, Journey and Memory Note photos and ignores Yearbook portraits', () => {
    const archiveId = `photo-count-${Date.now()}`;
    seed(archiveId, 5, 3, 2, 40);
    expect(archivePhotoCount(archiveId)).toBe(10);
    cleanup(archiveId);
  });

  it('allows the last photo at exactly the allowance and refuses the next one', () => {
    const archiveId = `photo-edge-${Date.now()}`;
    seed(archiveId, R2_LIMITS.maxArchivePhotos - 1, 0, 0, 0);
    expect(photoQuotaError(archiveId, 1)).toBeNull();
    expect(photoQuotaError(archiveId, 2)).toContain(String(R2_LIMITS.maxArchivePhotos));

    db.mediaItems.set(archiveId, Array.from({ length: R2_LIMITS.maxArchivePhotos }, (_, index) => ({
      id: `p${index}`, archiveId, type: 'image', url: `v${index}.jpg`, caption: '', altText: '',
      tags: [], notes: [], position: index, createdAt: new Date().toISOString()
    }) as any));
    expect(archivePhotoCount(archiveId)).toBe(R2_LIMITS.maxArchivePhotos);
    expect(photoQuotaError(archiveId, 1)).not.toBeNull();
    cleanup(archiveId);
  });

  it('does not count a Memory Note video as a photo', () => {
    const archiveId = `photo-wall-video-${Date.now()}`;
    seed(archiveId, 3, 2, 1, 0);
    db.wallPosts.set(archiveId, [
      ...(db.wallPosts.get(archiveId) || []),
      { id: 'wv', archiveId, authorName: 'A', text: 'video note', imageUrl: 'https://example.test/clip.mp4',
        cardStyle: 'polaroid', isPinned: false, isApproved: true, isHidden: false, likesCount: 0,
        position: 9, createdAt: new Date().toISOString() } as any
    ]);
    expect(archivePhotoCount(archiveId)).toBe(6);
    cleanup(archiveId);
  });

  it('keeps portraits and videos out of the photo allowance', () => {
    const archiveId = `photo-mixed-${Date.now()}`;
    seed(archiveId, R2_LIMITS.maxArchivePhotos, 0, 0, 250);
    // Portraits and videos do not consume photo slots.
    expect(photoQuotaError(archiveId, 1)).not.toBeNull();
    db.mediaItems.set(archiveId, [
      ...Array.from({ length: R2_LIMITS.maxArchivePhotos }, (_, index) => ({
        id: `p${index}`, archiveId, type: 'image', url: `v${index}.jpg`, caption: '', altText: '',
        tags: [], notes: [], position: index, createdAt: new Date().toISOString()
      }) as any),
      { id: 'vid1', archiveId, type: 'video', url: 'clip.mp4', caption: '', altText: '', tags: [], notes: [], position: 999, createdAt: new Date().toISOString() } as any
    ]);
    expect(archivePhotoCount(archiveId)).toBe(R2_LIMITS.maxArchivePhotos);
    cleanup(archiveId);
  });
});
