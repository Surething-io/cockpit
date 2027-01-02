import { expect, it } from 'vitest';
import { messageImageSrc, sameImages } from './messageImage';

const inline = { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' };
const byUrl = { ...inline, data: '', dataLength: 4, url: '/api/session/image?hash=1' };

it('shows a page image by URL and a sent one from its bytes', () => {
  expect(messageImageSrc(byUrl)).toBe(byUrl.url);
  expect(messageImageSrc(inline)).toBe('data:image/png;base64,AAAA');
});

it('matches a sent image with its persisted copy', () => {
  expect(sameImages([inline], [byUrl])).toBe(true);
  expect(sameImages([byUrl], [{ ...byUrl, url: '/api/session/image?sessionId=other&hash=1' }])).toBe(true);
  expect(sameImages([byUrl], [{ ...byUrl, url: '/api/session/image?hash=2' }])).toBe(false);
  expect(sameImages(undefined, undefined)).toBe(true);
  expect(sameImages([inline], undefined)).toBe(false);
  expect(sameImages([inline], [{ ...byUrl, dataLength: 8 }])).toBe(false);
  expect(sameImages([inline], [{ ...inline, data: 'BBBB' }])).toBe(false);
});
