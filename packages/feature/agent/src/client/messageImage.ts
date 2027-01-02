import type { MessageImage } from './types';

/** What an <img> shows: a history page's attachment by URL, a just-sent one from its inline bytes. */
export function messageImageSrc(image: MessageImage): string {
  return image.url ?? `data:${image.media_type};base64,${image.data}`;
}

const hashOf = (url: string) => new URLSearchParams(url.slice(url.indexOf('?'))).get('hash');

/**
 * Whether a live message and its persisted copy carry the same attachments. The persisted
 * one may be a URL without bytes (server compactImages), so its original length stands in.
 */
export function sameImages(a: MessageImage[] | undefined, b: MessageImage[] | undefined): boolean {
  if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
  return (a ?? []).every((image, i) => {
    const other = b![i];
    if (image.media_type !== other.media_type) return false;
    if (!image.url && !other.url) return image.data === other.data;
    // By content: a live run's URL may still name the provisional session id.
    if (image.url && other.url) return hashOf(image.url) === hashOf(other.url);
    return (image.dataLength ?? image.data.length) === (other.dataLength ?? other.data.length);
  });
}
