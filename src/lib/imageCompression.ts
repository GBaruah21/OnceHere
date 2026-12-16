const MB = 1024 * 1024;

export const IMAGE_SOURCE_LIMIT_BYTES = 10 * MB;
export const VIDEO_SOURCE_LIMIT_BYTES = 20 * MB;
export const IMAGE_COMPRESSION_TARGET_BYTES = 0.75 * MB;
const MAX_IMAGE_DIMENSION = 1600;
export const THUMBNAIL_MAX_DIMENSION = 480;

const ORIGINAL_UPLOAD_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif'
]);

export function canUploadOriginalImage(file: Pick<File, 'type'>): boolean {
  return ORIGINAL_UPLOAD_IMAGE_TYPES.has(file.type.toLowerCase());
}

function outputName(name: string): string {
  return `${name.replace(/\.[^.]+$/, '') || 'memory'}.webp`;
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error('This browser could not compress the image.')),
      'image/webp',
      quality
    );
  });
}

export type CompressionProfile = { maxDimension: number; targetBytes: number; minQuality: number };
export const DEFAULT_COMPRESSION_PROFILE: CompressionProfile = {
  maxDimension: MAX_IMAGE_DIMENSION, targetBytes: IMAGE_COMPRESSION_TARGET_BYTES, minQuality: 0.6
};
// Yearbook portraits are only shown as small cards and a modest detail view, so
// they do not need full-photo resolution (a 250-person yearbook adds up fast).
export const PORTRAIT_COMPRESSION_PROFILE: CompressionProfile = {
  maxDimension: 800, targetBytes: 0.15 * MB, minQuality: 0.5
};

export async function compressImageForUpload(file: File, profile: CompressionProfile = DEFAULT_COMPRESSION_PROFILE): Promise<File> {
  // Animated GIFs would be flattened by canvas, so preserve them as supplied.
  if (file.type === 'image/gif') return file;

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = objectUrl;
    await image.decode();

    const scale = Math.min(1, profile.maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    // Re-encoding an already-small image adds visible waiting without a useful
    // bandwidth saving.
    if (file.size <= profile.targetBytes && scale === 1) return file;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('This browser could not prepare the image.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    let quality = 0.86;
    let blob = await canvasToBlob(canvas, quality);
    while (blob.size > profile.targetBytes && quality > profile.minQuality) {
      quality -= 0.05;
      blob = await canvasToBlob(canvas, quality);
    }

    // Compression must actually save space; otherwise retain the original.
    if (blob.size >= file.size) return file;
    return new File([blob], outputName(file.name), {
      type: 'image/webp',
      lastModified: file.lastModified
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Small WebP copy (max 480px, usually 20-60 KB) used for grid tiles so visitors
 * only download the full photo when they open it. Returns null if anything fails;
 * the full image is then used in the grid exactly as before.
 */
export async function createImageThumbnail(file: File): Promise<File | null> {
  if (file.type === 'image/gif') return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = objectUrl;
    await image.decode();
    const scale = Math.min(1, THUMBNAIL_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas, 0.72);
    // Not worth a second object if it is not clearly smaller.
    if (blob.size >= file.size * 0.8) return null;
    return new File([blob], `thumb-${outputName(file.name)}`, { type: 'image/webp', lastModified: file.lastModified });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Medium preview used by the lightbox and by every in-page photo, so a visitor
 * never downloads an original just by looking. 1280px long edge, WebP, quality
 * stepped down until it fits the target. The original stays available behind an
 * explicit "view original" action.
 */
export const PREVIEW_MAX_DIMENSION = 1280;
export const PREVIEW_TARGET_BYTES = 80 * 1024;

export async function createImagePreview(file: File): Promise<File | null> {
  if (file.type === 'image/gif') return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = objectUrl;
    await image.decode();
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    const scale = Math.min(1, PREVIEW_MAX_DIMENSION / longest);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    let quality = 0.78;
    let blob = await canvasToBlob(canvas, quality);
    while (blob.size > PREVIEW_TARGET_BYTES && quality > 0.5) {
      quality -= 0.06;
      blob = await canvasToBlob(canvas, quality);
    }
    // If the source is already smaller than the preview target, skip the object.
    if (blob.size >= file.size * 0.9) return null;
    return new File([blob], `preview-${outputName(file.name)}`, { type: 'image/webp', lastModified: file.lastModified });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Poster frame for an uploaded video, captured in the browser from the file the
 * person just chose. No transcoding, no server work.
 *
 * The poster is the video's first frame. Only when that frame is black or blank
 * does it look further in: the middle first, then offsets either side, until a
 * frame with real picture is found. If the video has no usable frame at all it
 * returns null and the tile stays on the plain play card, never a black poster.
 */
export async function createVideoPoster(file: File): Promise<File | null> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Video poster timed out')), 15000);
      video.onloadedmetadata = () => { window.clearTimeout(timer); resolve(); };
      video.onerror = () => { window.clearTimeout(timer); reject(new Error('Video could not be read')); };
    });
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const scale = Math.min(1, PREVIEW_MAX_DIMENSION / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;

    const seek = async (seconds: number) => {
      if (seconds <= 0) return;
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => resolve(), 8000);
        video.onseeked = () => { window.clearTimeout(timer); resolve(); };
        try { video.currentTime = seconds; } catch { window.clearTimeout(timer); resolve(); }
      });
    };

    // Brightness and spread of what was just drawn: a black or flat frame has
    // almost no spread, and a black one has almost no brightness.
    const frameStats = () => {
      const probe = document.createElement('canvas');
      probe.width = 64; probe.height = 36;
      const pctx = probe.getContext('2d');
      if (!pctx) return { mean: 128, spread: 40 };
      pctx.drawImage(canvas, 0, 0, 64, 36);
      const data = pctx.getImageData(0, 0, 64, 36).data;
      let sum = 0; let sumSq = 0; const n = data.length / 4;
      for (let i = 0; i < data.length; i += 4) {
        const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        sum += gray; sumSq += gray * gray;
      }
      const mean = sum / n;
      return { mean, spread: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) };
    };
    const usable = (st: { mean: number; spread: number }) => st.mean >= 20 && st.spread >= 6;

    // First frame, then the middle, then either side of it.
    const candidates = duration > 0
      ? [0, duration * 0.5, duration * 0.4, duration * 0.6, duration * 0.3, duration * 0.7, duration * 0.2, duration * 0.8, duration * 0.1, duration * 0.9]
      : [0];
    let captured = false;
    for (const seconds of candidates) {
      const at = Math.max(0, Math.min(seconds, Math.max(0, duration - 0.05)));
      await seek(at);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (usable(frameStats())) { captured = true; break; }
    }
    if (!captured) return null;

    let quality = 0.75;
    let blob = await canvasToBlob(canvas, quality);
    while (blob.size > PREVIEW_TARGET_BYTES && quality > 0.5) {
      quality -= 0.06;
      blob = await canvasToBlob(canvas, quality);
    }
    return new File([blob], `poster-${file.name.replace(/\.[^.]+$/, '') || 'video'}.webp`, { type: 'image/webp', lastModified: file.lastModified });
  } catch {
    return null;
  } finally {
    video.src = '';
    URL.revokeObjectURL(objectUrl);
  }
}
