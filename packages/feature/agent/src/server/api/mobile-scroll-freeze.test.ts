import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

let home: string;
let POST: (request: Request) => Promise<Response>;
const post = (body: unknown) => POST(new Request('http://localhost/api/mobile/scroll-freeze', { method: 'POST', body: JSON.stringify(body) }));

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'cockpit-freeze-'));
  vi.stubEnv('COCKPIT_HOME', home);
  vi.resetModules();
  POST = (await import('./mobile-scroll-freeze')).POST as unknown as typeof POST;
});
afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

it('keeps the latest reports and refuses what is not one', async () => {
  for (let n = 0; n < 22; n++) expect((await post({ n })).status).toBe(200);
  expect((await post([1])).status).toBe(400);
  expect((await post({ big: 'x'.repeat(40_000) })).status).toBe(400);
  const { freezes } = JSON.parse(await readFile(join(home, 'mobile-scroll-freezes.json'), 'utf8')) as { freezes: Array<{ n: number; at: string }> };
  expect(freezes.map((freeze) => freeze.n)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
  expect(Date.parse(freezes[0].at)).not.toBeNaN();
});
