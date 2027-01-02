/**
 * Take the attached images out of a history page or a live run: each goes out as a URL that
 * /api/session/image answers, and the browser loads it after the text is up.
 *
 * Why: an attachment is inline base64 in the transcript, which gzip hardly
 * shrinks. Two pasted screenshots were 450KB of a 525KB page, and over a phone
 * link all of it stood between opening a session and seeing its first message.
 *
 * The URL names the image by its content, so it stays right when the transcript
 * is edited, forked or re-read, and the response can be cached for good.
 *
 * Never mutates: the messages come from a parse shared by every reader
 * (parsedHistoryCache).
 */
import { createHash } from 'node:crypto';
import type { ChatMessage, MessageImage } from './transcriptParsers';

/** The bytes are served from our own origin, so a recorded type is never trusted beyond raster images. */
export const RASTER_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Base64 characters up to which an image stays inline: cheaper than a request of its own. */
export const INLINE_IMAGE_MAX = 4096;

// One hash per parsed image: a cached parse is read by every page and every image request.
const hashes = new WeakMap<MessageImage, string>();
export function imageHash(image: MessageImage): string {
  let hash = hashes.get(image);
  if (!hash) {
    hash = createHash('sha256').update(image.media_type).update('\0').update(image.data).digest('hex');
    hashes.set(image, hash);
  }
  return hash;
}

const isExternal = (image: MessageImage) =>
  typeof image.data === 'string' && image.data.length > INLINE_IMAGE_MAX && RASTER_TYPES.has(image.media_type);

const toUrl = (image: MessageImage, cwd: string, sessionId: string): MessageImage => isExternal(image) ? {
  ...image, data: '', dataLength: image.data.length,
  url: `/api/session/image?${new URLSearchParams({ cwd, sessionId, hash: imageHash(image) })}`,
} : image;

export function compactImages(messages: ChatMessage[], cwd: string, sessionId: string): ChatMessage[] {
  return messages.map((message) => message.images?.some(isExternal)
    ? { ...message, images: message.images.map((image) => toUrl(image, cwd, sessionId)) }
    : message);
}

const runImages = (event: unknown): MessageImage[] => {
  const images = (event as { _images?: unknown } | null)?._images;
  return Array.isArray(images) ? images : [];
};

/**
 * The same for one event of a live run, whose user messages carry `_images`. An error's
 * `undeliveredInputs` keep their bytes: that copy may be the only one left.
 */
export function compactRunEvent(event: unknown, cwd: string, sessionId: string): unknown {
  const images = runImages(event);
  if (!images.some(isExternal)) return event;
  return { ...(event as object), _images: images.map((image) => toUrl(image, cwd, sessionId)) };
}

/** An image of a run still held in memory: the engine may not have written it to disk yet. */
export function findRunImageByHash(events: unknown[], hash: string): MessageImage | null {
  for (const event of events) {
    const found = runImages(event).find((image) => isExternal(image) && imageHash(image) === hash);
    if (found) return found;
  }
  return null;
}

export function findImageByHash(messages: ChatMessage[], hash: string): MessageImage | null {
  for (const message of messages) {
    const found = message.images?.find((image) => isExternal(image) && imageHash(image) === hash);
    if (found) return found;
  }
  return null;
}
