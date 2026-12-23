import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowCall } from '@cockpit/feature-workspace/server/windows';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-windows-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  process.env.COCKPIT_PORT = '45671';
  return dir;
});
const opened = vi.hoisted(() => ({ urls: [] as string[], works: true }));
vi.mock('../../../../packages/feature/workspace/src/server/openBrowser', () => ({ openBrowser: (url: string) => Effect.sync(() => { opened.urls.push(url); return opened.works; }) }));
/** Windows that answer, as the page does: ack every call addressed to them. */
const alive = vi.hoisted(() => new Map<string, WindowCall[]>());
vi.mock('@cockpit/effect-runtime/server/globalStateBroadcast', () => ({
  broadcastToGlobalState: (m: WindowCall) => {
    const calls = alive.get(m.windowId);
    if (!calls) return;
    calls.push(m);
    void post(ack, { callId: m.callId });
  },
}));

import { CLAUDE_PROJECTS_DIR, encodePath } from '@cockpit/shared-utils';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { GET as focus } from './focus/route';
import { POST as show } from './show/route';
import { POST as report } from './report/route';
import { POST as ack } from './ack/route';

type Route = (req: Request) => Promise<Response>;
const post = (route: unknown, body: unknown) => (route as Route)(new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) }));
const focused = async () => (await (await (focus as unknown as Route)(new Request('http://x/api'))).json()).focus;
const showing = async (body: unknown) => (await post(show, body)).json();

mkdirSync(join(root, 'project'), { recursive: true });
const cwd = join(realpathSync(root), 'project');
const SESSION = '00000001-0000-4000-8000-000000000000';
const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `${SESSION}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SESSION, cwd, message: { role: 'user', content: 'Fix login' } })}\n`);

const open = (windowId: string, o: object = {}) => {
  alive.set(windowId, []);
  return post(report, { windowId, cwd, sessionId: SESSION, view: 'agent', focused: false, canShow: true, ...o });
};
const wait = (ms: number) => Effect.runPromise(Effect.sleep(ms));

beforeEach(async () => {
  for (const id of ['a', 'b', 'c']) await post(report, { windowId: id, closed: true });
  alive.clear();
  opened.urls.length = 0;
  opened.works = true;
});
afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

describe('cockpit focus and show', () => {
  it('focus is the window used last, also after the user left it', async () => {
    expect(await focused()).toBeNull();
    await open('a');
    expect(await focused()).toBeNull();
    await open('a', { focused: true, view: 'console' });
    expect(await focused()).toMatchObject({ cwd, sessionId: SESSION, title: 'Fix login', view: 'console', focused: true });
    await wait(5);
    await open('b', { focused: true, sessionId: null });
    // The first window's "left" arrives after the second one's "came".
    await open('a', { focused: false });
    expect(await focused()).toMatchObject({ sessionId: null, focused: true });
    await post(report, { windowId: 'b', closed: true });
    expect(await focused()).toMatchObject({ sessionId: SESSION, focused: false, leftAt: expect.any(Number) });
  });

  it('show moves only the last used window that can go there, and skips one that is gone', async () => {
    await open('a', { focused: true });
    await wait(5);
    await open('b', { focused: true });
    await wait(5);
    await open('c', { focused: true, canShow: false });
    expect(await showing({ sessionId: SESSION })).toMatchObject({ cwd, sessionId: SESSION, shown: 'window', focused: true });
    expect(alive.get('b')!.map((c) => c.show)).toEqual([{ cwd, sessionId: SESSION }]);
    expect([alive.get('a'), alive.get('c')]).toEqual([[], []]);
    alive.delete('b');
    expect(await showing({ cwd })).toMatchObject({ shown: 'window' });
    expect(alive.get('a')!.map((c) => c.show)).toEqual([{ cwd }]);
    expect(opened.urls).toEqual([]);
  });

  it('with no window, show opens the workspace in the browser, or says it could not', async () => {
    expect(await showing({ sessionId: SESSION })).toMatchObject({ shown: 'browser' });
    const url = new URL(opened.urls[0]);
    expect([url.origin, url.pathname, Object.fromEntries(url.searchParams)]).toEqual(['http://localhost:45671', '/', { cwd, sessionId: SESSION, view: 'agent' }]);
    opened.works = false;
    expect(await showing({ cwd })).toMatchObject({ shown: null });
  });

  it('refuses an unknown session, a wrong project and a missing directory before moving anything', async () => {
    await open('a', { focused: true });
    expect((await post(show, { sessionId: 'nope-0000' })).status).toBe(404);
    expect((await post(show, { sessionId: SESSION, cwd: root })).status).toBe(404);
    expect((await post(show, { cwd: join(cwd, 'gone') })).status).toBe(400);
    expect((await post(show, {})).status).toBe(400);
    expect(alive.get('a')).toEqual([]);
    expect(opened.urls).toEqual([]);
  });

  it('works through the CLI', async () => {
    const port = await serveRoutes({ 'GET /api/windows/focus': focus, 'POST /api/windows/show': show });
    const none = await runCli(['focus'], { port });
    expect(none).toMatchObject({ code: 1, stdout: '' });
    await open('a', { focused: true });
    const at = await runCli(['focus'], { port });
    expect(at.code).toBe(0);
    expect(at.stdout).toContain(`session  ${SESSION}  Fix login\npanel    agent\nwindow   in front\n`);
    expect(await runCli(['session', SESSION, 'show'], { port })).toMatchObject({ code: 0, stdout: `shown  ${SESSION}\n`, stderr: '' });
    await open('a', { focused: false });
    const behind = await runCli(['project', 'show', cwd], { port });
    expect(behind).toMatchObject({ code: 0, stdout: `shown  ${cwd}\n` });
    expect(behind.stderr).toContain('not in front');
    alive.clear();
    opened.works = false;
    const failed = await runCli(['session', SESSION, 'show'], { port });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain(`http://localhost:${port}/project?`);
    expect((await runCli(['session', 'nope-0000', 'show'], { port })).code).toBe(2);
  }, 60_000);
});
