/**
 * POST /api/skills takes the absolute path of a SKILL.md in this platform's own
 * form (drive-qualified on Windows) and refuses a relative one.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let home: string;
let api: typeof import('./index');

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-add-skill-'));
  vi.stubEnv('COCKPIT_HOME', home);
  api = await import('./index');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const add = (path: string) => api.POST(new Request('http://localhost/api/skills', { method: 'POST', body: JSON.stringify({ path }) }));

it('adds a skill by its absolute path and refuses a relative one', async () => {
  const file = join(home, 'SKILL.md');
  writeFileSync(file, '---\nname: probe\ndescription: A probe\n---\nBody\n');
  const res = await add(file);
  expect(res.status, await res.clone().text()).toBe(200);
  const skills = await (await api.GET(new Request('http://localhost/api/skills'))).json();
  expect(skills.map((s: { path: string }) => s.path)).toEqual([file]);
  expect((await add('SKILL.md')).status).toBe(400);
});
