import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-sessions-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  return dir;
});
const sent = vi.hoisted(() => [] as unknown[]);
const running = vi.hoisted(() => new Set<string>());
vi.mock('@cockpit/effect-runtime/server/globalStateBroadcast', () => ({ broadcastToGlobalState: (m: unknown) => { sent.push(m); } }));
vi.mock('@cockpit/feature-agent/server/sessionRunHub', async (original) => ({
  ...await original<Record<string, unknown>>(),
  isRunActive: (id: string) => running.has(id),
}));

import { CLAUDE_PROJECTS_DIR, GLOBAL_STATE_FILE, PINNED_SESSIONS_FILE, encodePath } from '@cockpit/shared-utils';
import { cleanupAll, runCli, serveRoutes } from '../../../../../constraints/cliHarness';
import { POST as star } from '../../pinned-sessions/star/route';
import { POST as changePin } from '../../pinned-sessions/route';
import { GET as list } from './route';

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const [RUNNING, UNREAD, IDLE, OLD, GONE] = [1, 2, 3, 4, 5].map(id);
mkdirSync(join(root, 'a'), { recursive: true });
mkdirSync(join(root, 'b'));
const [a, b] = [join(realpathSync(root), 'a'), join(realpathSync(root), 'b')];

function transcript(cwd: string, sessionId: string, prompt: string) {
  const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId, cwd, message: { role: 'user', content: prompt } })}\n`);
}

type Route = (req: Request) => Promise<Response>;
const setStar = (body: unknown) => (star as unknown as Route)(new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) }));
const get = async (query = '') => {
  const res = await (list as unknown as Route)(new Request(`http://x/api/sessions/recent${query}`));
  return { status: res.status, ids: ((await res.json()).sessions ?? []).map((s: { sessionId: string }) => s.sessionId) };
};
const pinned = () => JSON.parse(readFileSync(PINNED_SESSIONS_FILE, 'utf8'));

beforeEach(() => {
  mkdirSync(join(root, 'cockpit'), { recursive: true });
  running.clear();
  running.add(RUNNING);
  transcript(a, RUNNING, 'Running work');
  transcript(a, UNREAD, 'Finished work');
  transcript(b, IDLE, 'Quiet work');
  transcript(b, OLD, 'Old favorite');
  writeFileSync(GLOBAL_STATE_FILE, JSON.stringify({ sessions: [
    { cwd: b, sessionId: IDLE, lastActive: 1_000, status: 'normal' },
    { cwd: a, sessionId: RUNNING, lastActive: 3_000, status: 'loading' },
    { cwd: a, sessionId: UNREAD, lastActive: 2_000, status: 'unread' },
  ] }));
  writeFileSync(PINNED_SESSIONS_FILE, JSON.stringify([{ cwd: b, sessionId: OLD }, { cwd: a, sessionId: UNREAD }, { cwd: b, sessionId: GONE }]));
  sent.length = 0;
});
afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

describe('session list, star and unstar', () => {
  it('lists newest first and filters by status, project and favorite', async () => {
    const before = readFileSync(GLOBAL_STATE_FILE, 'utf8');
    expect((await get()).ids).toEqual([RUNNING, UNREAD, IDLE]);
    expect((await get('?status=running')).ids).toEqual([RUNNING]);
    expect((await get('?status=unread')).ids).toEqual([UNREAD]);
    expect((await get(`?cwd=${encodeURIComponent(b)}`)).ids).toEqual([IDLE]);
    // Favorites keep the user's order and include the ones the recent feed dropped.
    expect((await get('?starred=1')).ids).toEqual([OLD, UNREAD, GONE]);
    expect((await get('?starred=1&status=unread')).ids).toEqual([UNREAD]);
    expect((await get('?status=done')).status).toBe(400);
    expect(readFileSync(GLOBAL_STATE_FILE, 'utf8')).toBe(before);
  });

  it('stars one session by id alone, and concurrent ones all land', async () => {
    await Effect.runPromise(Effect.all([RUNNING, IDLE].map((sessionId) => Effect.promise(() => setStar({ sessionId, starred: true }))), { concurrency: 'unbounded' }));
    expect(pinned()).toHaveLength(5);
    expect(pinned()).toContainEqual({ cwd: b, sessionId: IDLE });
    expect(sent).toEqual([{ type: 'pinned-sessions-changed' }, { type: 'pinned-sessions-changed' }]);
    expect(await (await setStar({ sessionId: IDLE, starred: true })).json()).toMatchObject({ cwd: b, changed: false });
    expect(sent).toHaveLength(2);
  });

  it('unstars a session whose transcript is gone', async () => {
    expect((await setStar({ sessionId: GONE, starred: false })).status).toBe(200);
    expect(pinned().map((s: { sessionId: string }) => s.sessionId)).toEqual([OLD, UNREAD]);
  });

  it('a window that read the favorites earlier undoes nothing a command did since', async () => {
    const send = (body: unknown) => (changePin as unknown as Route)(new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) }));
    // The window still shows [OLD, UNREAD, GONE]; meanwhile the CLI stars IDLE and unstars GONE.
    await setStar({ sessionId: IDLE, starred: true });
    await setStar({ sessionId: GONE, starred: false });
    expect((await send({ change: { type: 'reorder', sessionIds: [UNREAD, GONE, OLD] } })).status).toBe(200);
    expect(pinned().map((s: { sessionId: string }) => s.sessionId)).toEqual([UNREAD, OLD, IDLE]);
    expect((await send({ change: { type: 'unstar', sessionId: OLD } })).status).toBe(200);
    expect((await send({ change: { type: 'star', sessionId: RUNNING, cwd: a, title: 'not stored' } })).status).toBe(200);
    expect(pinned()).toEqual([{ cwd: a, sessionId: UNREAD }, { cwd: b, sessionId: IDLE }, { cwd: a, sessionId: RUNNING }]);
    expect(sent).toHaveLength(5);
    expect((await send({ change: { type: 'unstar', sessionId: OLD } })).status).toBe(200);
    expect(sent).toHaveLength(5);
    for (const body of [{ sessions: [] }, { change: { type: 'star', sessionId: OLD } }, null]) expect((await send(body)).status).toBe(400);
    expect(pinned()).toHaveLength(3);
  });

  it('refuses an unknown id, a project that does not hold the session, and a malformed file', async () => {
    expect((await setStar({ sessionId: id(9), starred: true })).status).toBe(404);
    expect((await setStar({ sessionId: id(9), starred: false })).status).toBe(404);
    expect((await setStar({ sessionId: IDLE, cwd: a, starred: true })).status).toBe(404);
    expect(pinned()).toHaveLength(3);
    writeFileSync(PINNED_SESSIONS_FILE, '[{');
    expect((await setStar({ sessionId: IDLE, starred: true })).status).toBe(503);
    expect(readFileSync(PINNED_SESSIONS_FILE, 'utf8')).toBe('[{');
    expect(sent).toEqual([]);
  });

  it('works through the CLI', async () => {
    const port = await serveRoutes({ 'GET /api/sessions/recent': list, 'POST /api/pinned-sessions/star': star });
    const cli = (...argv: string[]) => runCli(['session', ...argv], { port });
    const all = await cli('list');
    expect(all).toMatchObject({ code: 0, stderr: '# 3 sessions: 1 running · 1 unread · 1 idle\n' });
    expect(all.stdout.split('\n')[1]).toBe(`unread   ${UNREAD}  1970-01-01 00:00  claude  Finished work  ${a}  ★`);
    expect((await cli('list', '--starred')).stdout.split('\n')[0]).toBe(`idle     ${OLD}  -                 claude  Old favorite  ${b}  ★`);
    expect((await cli('list', '--status', 'running', '--cwd', b)).code).toBe(1);
    expect((await cli('list', '--status', 'done')).code).toBe(2);
    expect((await cli('list', 'words')).code).toBe(2);
    const starred = await cli(IDLE, 'star');
    expect(starred).toMatchObject({ code: 0, stdout: `starred  ${IDLE}  ${b}\n` });
    expect(starred.stderr).toContain(`http://localhost:${port}/`);
    expect((await cli(IDLE, 'star')).stdout).toBe(`already starred  ${IDLE}  ${b}\n`);
    expect((await cli(IDLE, 'unstar')).stdout).toBe(`unstarred  ${IDLE}  ${b}\n`);
    expect((await cli(id(9), 'star')).code).toBe(2);
  }, 60_000);
});
