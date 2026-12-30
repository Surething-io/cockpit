import type { ImageInfo, ImageMediaType } from '../types';

// Phone photos run to 10 MB and more, over a link that may be a tunnel. Anything past these
// is redrawn as a JPEG that a model reads just as well.
const MAX_EDGE = 2000;
const KEEP_BYTES = 1024 * 1024;
// A GIF would lose its animation when redrawn, so it is sent as it is, up to the desktop limit.
const MAX_GIF_BYTES = 5 * 1024 * 1024;
const SENDABLE: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] satisfies ImageMediaType[];

/** The size an image is sent at: its longer edge capped, never enlarged. */
function fitWithin(width: number, height: number, edge = MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, edge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read image'));
    reader.readAsDataURL(file);
  });
}

function decode(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode image'));
    image.src = url;
  });
}

function toImageInfo(dataUrl: string, mediaType: ImageMediaType): ImageInfo {
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    data: dataUrl.slice(dataUrl.indexOf(',') + 1),
    preview: dataUrl,
    media_type: mediaType,
  };
}

/**
 * A picked or pasted file as a message attachment. Rejects when this browser cannot decode
 * it (HEIC outside Safari) or a GIF is too large.
 */
export async function attachImage(file: File): Promise<ImageInfo> {
  if (file.type === 'image/gif' && file.size > MAX_GIF_BYTES) throw new Error('GIF is too large');
  const url = URL.createObjectURL(file);
  try {
    const image = await decode(url);
    const size = fitWithin(image.naturalWidth, image.naturalHeight);
    const fits = file.size <= KEEP_BYTES && size.width === image.naturalWidth && size.height === image.naturalHeight;
    if (SENDABLE.includes(file.type) && (fits || file.type === 'image/gif')) {
      return toImageInfo(await readDataUrl(file), file.type as ImageMediaType);
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    // JPEG has no transparency: without a ground, clear areas come out black.
    context.fillStyle = 'white';
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(image, 0, 0, size.width, size.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    if (!dataUrl.startsWith('data:image/jpeg')) throw new Error('Could not encode image');
    return toImageInfo(dataUrl, 'image/jpeg');
  } finally {
    URL.revokeObjectURL(url);
  }
}
