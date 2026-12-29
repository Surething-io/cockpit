import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-projects-test-${process.pid}`;
  process.env.COCKPIT_HOME = dir;
  return dir;
});
const sent = vi.hoisted(() => [] as unknown[]);
vi.mock('@cockpit/effect-runtime/server/globalStateBroadcast', () => ({ broadcastToGlobalState: (m: unknown) => { sent.push(m); } }));

import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { GET, POST as change } from './route';
import { POST as open } from './open/route';
import { POST as close } from './close/route';
import { POST as star } from './star/route';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-projects-dirs-')));
const dirs = Array.from({ length: 8 }, (_, i) => join(root, `p${i}`));
dirs.forEach((d) => mkdirSync(d));

type Route = (req: Request) => Promise<Response>;
const post = (route: unknown, body: unknown) => (route as Route)(new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) }));
const read = async () => (await (GET as unknown as Route)(new Request('http://x/api'))).json() as Promise<{ projects: { cwd: string; starred?: boolean }[]; activeIndex: number; collapsed: boolean }>;

beforeEach(async () => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'projects.json'), JSON.stringify({ projects: [{ cwd: dirs[0], starred: true }, { cwd: dirs[1] }], activeIndex: 1, collapsed: true }));
  sent.length = 0;
});
afterAll(() => { cleanupAll(); rmSync(home, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); });

describe('/api/projects/open, /close and /star', () => {
  it('opens one project, keeps the rest of the file, and tells the windows once', async () => {
    const res = await post(open, { cwd: dirs[2] });
    expect(await res.json()).toEqual({ cwd: dirs[2], opened: true, link: `/project?cwd=${encodeURIComponent(dirs[2])}` });
    expect(await (await post(open, { cwd: dirs[2] })).json()).toMatchObject({ opened: false });
    expect(await read()).toEqual({ projects: [{ cwd: dirs[0], starred: true }, { cwd: dirs[1] }, { cwd: dirs[2] }], activeIndex: 1, collapsed: true });
    expect(sent).toEqual([{ type: 'project-list-changed', changes: [{ type: 'open', cwd: dirs[2] }] }]);
  });

  it('concurrent opens all land', async () => {
    await Effect.runPromise(Effect.all(dirs.map((cwd) => Effect.promise(() => post(open, { cwd }))), { concurrency: 'unbounded' }));
    expect((await read()).projects.map((p) => p.cwd).sort()).toEqual([...dirs].sort());
  });

  it('closes one project, also when its directory is gone', async () => {
    rmSync(dirs[0], { recursive: true });
    expect((await post(close, { cwd: dirs[0] })).status).toBe(200);
    mkdirSync(dirs[0]);
    expect(await read()).toMatchObject({ projects: [{ cwd: dirs[1] }], activeIndex: 0 });
    expect(sent).toEqual([{ type: 'project-list-changed', changes: [{ type: 'close', cwd: dirs[0] }] }]);
  });

  it('refuses a directory that does not exist and a project that is not open', async () => {
    expect((await post(open, { cwd: join(root, 'nope') })).status).toBe(400);
    expect((await post(open, { cwd: 'relative' })).status).toBe(400);
    expect((await post(close, { cwd: dirs[5] })).status).toBe(400);
    expect((await read()).projects).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  it('stars one open project and tells the windows only when it changed', async () => {
    expect(await (await post(star, { cwd: dirs[1], starred: true })).json()).toMatchObject({ cwd: dirs[1], starred: true, changed: true });
    expect(await (await post(star, { cwd: dirs[1], starred: true })).json()).toMatchObject({ changed: false });
    expect((await read()).projects).toEqual([{ cwd: dirs[0], starred: true }, { cwd: dirs[1], starred: true }]);
    expect((await post(star, { cwd: dirs[5], starred: false })).status).toBe(400);
    expect((await post(star, { cwd: dirs[1] })).status).toBe(400);
    expect(sent).toEqual([{ type: 'project-list-changed', changes: [{ type: 'star', cwd: dirs[1] }] }]);
  });

  it('a window that read the list earlier undoes nothing a command did since', async () => {
    // The window still shows [0*, 1]; meanwhile the CLI opens 2 and closes 0.
    await post(open, { cwd: dirs[2] });
    await post(close, { cwd: dirs[0] });
    sent.length = 0;
    const changes = [
      { type: 'collapse', collapsed: false }, { type: 'select', cwd: dirs[1] }, { type: 'star', cwd: dirs[1] },
      { type: 'reorder', cwds: [dirs[1], dirs[0]] }, { type: 'unstar', cwd: dirs[0] },
    ];
    for (const one of changes) expect((await post(change, { changes: [one] })).status).toBe(200);
    expect(await read()).toEqual({ projects: [{ cwd: dirs[1], starred: true }, { cwd: dirs[2] }], activeIndex: 0, collapsed: false });
    // What a window shows is its own; only the star is news to the others.
    expect(sent).toEqual([{ type: 'project-list-changed', changes: [{ type: 'star', cwd: dirs[1] }] }]);
  });

  it('a window opens a project below the one it shows, and the other windows are told where', async () => {
    const opened = { type: 'open', cwd: dirs[2], after: dirs[0] };
    expect((await post(change, { changes: [opened, { type: 'select', cwd: dirs[2] }] })).status).toBe(200);
    expect(await read()).toMatchObject({ projects: [{ cwd: dirs[0] }, { cwd: dirs[2] }, { cwd: dirs[1] }], activeIndex: 1 });
    expect(sent).toEqual([{ type: 'project-list-changed', changes: [opened] }]);
  });

  it('refuses a whole list, and changes it does not know', async () => {
    for (const body of [{ projects: [], activeIndex: 0, collapsed: false }, { changes: [] }, { changes: [{ type: 'open', cwd: dirs[3] }, { type: 'clear' }] }, null]) {
      expect((await post(change, body)).status).toBe(400);
    }
    expect((await read()).projects).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  it('the CLI lists, opens, closes and stars through them', async () => {
    const port = await serveRoutes({ 'GET /api/projects': GET, 'POST /api/projects/open': open, 'POST /api/projects/close': close, 'POST /api/projects/star': star });
    const cli = (...argv: string[]) => runCli(['project', ...argv], { port });
    expect(await cli('list')).toMatchObject({ code: 0, stdout: `1   ${dirs[0]}  ★\n2   ${dirs[1]}\n`, stderr: '# 2 projects: 1 starred\n' });
    const opened = await cli('open', `${dirs[2]}/`);
    expect(opened).toMatchObject({ code: 0, stdout: `opened  ${dirs[2]}\n` });
    expect(opened.stderr).toContain(`http://localhost:${port}/project?cwd=`);
    expect((await cli('open', dirs[2])).stdout).toBe(`already open  ${dirs[2]}\n`);
    expect(await cli('close', dirs[2])).toMatchObject({ code: 0, stdout: `closed  ${dirs[2]}\n` });
    const again = await cli('close', dirs[2]);
    expect(again.code).toBe(2);
    expect(again.stderr).toContain('is not an open project');
    expect((await cli('open', join(root, 'nope'))).code).toBe(2);
    expect((await cli('open')).code).toBe(2);
    expect((await cli('star', dirs[1])).stdout).toBe(`starred  ${dirs[1]}\n`);
    expect(await cli('star', dirs[1])).toMatchObject({ code: 0, stdout: `already starred  ${dirs[1]}\n` });
    expect((await cli('unstar', dirs[0])).stdout).toBe(`unstarred  ${dirs[0]}\n`);
    expect((await cli('list')).stdout).toBe(`1   ${dirs[0]}\n2   ${dirs[1]}  ★\n`);
    expect((await cli('star', dirs[4])).code).toBe(2);
  }, 60_000);
});
