import { db } from './db.js';
import { R2_LIMITS } from './r2.js';

const VIDEO_URL_RE = /(?:^data:video\/|\.(?:mp4|webm|mov|m4v|ogv)(?:[?#]|$))/i;

function isVideoUrl(value: unknown): boolean {
  return typeof value === 'string' && VIDEO_URL_RE.test(value);
}

/**
 * Photos that count toward the archive-wide photo allowance: Media Vault
 * images, Journey attachments that are not videos, and Memory Notes with an
 * image. Yearbook portraits are deliberately excluded, so a large yearbook
 * never eats the photo allowance.
 */
export function archivePhotoCount(archiveId: string, exceptTimelineEventId?: string): number {
  const vaultPhotos = db.getMediaItems(archiveId).filter((item) => item.type === 'image').length;
  const journeyPhotos = db.getTimelineEvents(archiveId)
    .filter((event) => event.id !== exceptTimelineEventId && Boolean(event.mediaUrl) && !isVideoUrl(event.mediaUrl))
    .length;
  const wallPhotos = db.getWallPosts(archiveId, true)
    .filter((post) => Boolean(post.imageUrl) && !isVideoUrl(post.imageUrl))
    .length;
  return vaultPhotos + journeyPhotos + wallPhotos;
}

export function photoQuotaError(archiveId: string, incomingPhotos = 1, exceptTimelineEventId?: string): string | null {
  if (archivePhotoCount(archiveId, exceptTimelineEventId) + incomingPhotos <= R2_LIMITS.maxArchivePhotos) return null;
  return `This archive has reached its limit of ${R2_LIMITS.maxArchivePhotos} photos across Media Vault, Journey and Memory Notes. Yearbook portraits are not counted in this limit.`;
}
