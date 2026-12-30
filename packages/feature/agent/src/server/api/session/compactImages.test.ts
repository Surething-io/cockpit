import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let sessionPath = '';
vi.mock('./sessionStore', async (original) => ({
  ...(await original<typeof import('./sessionStore')>()),
  resolveSessionPath: async (_cwd: string, id: string) => id === 'main' ? { engine: 'claude', sessionPath } : null,
}));

let dir: string;
let GET: typeof import('./image').GET;
let POST: typeof import('../session-by-path').POST;
const large = Buffer.alloc(30_000, 7).toString('base64');
const html = Buffer.alloc(30_000, 60).toString('base64');
const source = (data: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data } });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cockpit-compact-images-'));
  sessionPath = join(dir, 'main.jsonl');
  await writeFile(sessionPath, `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: 'user', content: [source(large), source('AAAA'), source(html, 'text/html')] } })}\n`);
  ({ GET } = await import('./image'));
  ({ POST } = await import('../session-by-path'));
}, 30_000);
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

const image = (url: string) => GET(new Request(`http://test.local${url}`));

it('sends a large attachment as a URL that returns its exact bytes', async () => {
  const response = await POST(new Request('http://test.local/api/session-by-path', {
    method: 'POST', body: JSON.stringify({ cwd: '/a b&c', sessionId: 'main', limit: 10 }),
  }));
  const [first, small, untrusted] = (await response.json()).messages[0].images;
  expect(first).toMatchObject({ media_type: 'image/png', data: '', dataLength: large.length });
  expect(small).toEqual({ type: 'base64', media_type: 'image/png', data: 'AAAA' });
  // Not a raster type: never offered from our own origin.
  expect(untrusted.url).toBeUndefined();

  const loaded = await image(first.url);
  expect(loaded.status).toBe(200);
  expect(loaded.headers.get('content-type')).toBe('image/png');
  expect(loaded.headers.get('cache-control')).toContain('immutable');
  expect(Buffer.from(await loaded.arrayBuffer()).toString('base64')).toBe(large);

  expect((await image(first.url.replace(/hash=.*/, `hash=${'0'.repeat(64)}`))).status).toBe(404);
  expect((await image(first.url.replace(/hash=.*/, 'hash=nope'))).status).toBe(400);
  expect((await image(first.url.replace('sessionId=main', 'sessionId=other'))).status).toBe(404);
});
