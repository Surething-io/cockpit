import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Effect, Fiber } from 'effect';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-overview-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  return dir;
});

import { CLAUDE_PROJECTS_DIR, GLOBAL_STATE_FILE, encodePath } from '@cockpit/shared-utils';
import { taskItem } from '@cockpit/feature-agent/server/api/overview';
import { awaitExternalSecret, awaitSecret } from '@cockpit/feature-agent/server/secretRequests';
import { markRunIdle, releaseRun, startRun } from '@cockpit/feature-agent/server/sessionRunHub';
import type { ScheduledTask } from '@cockpit/feature-agent/server/scheduledTasks';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { GET } from './route';
import { GET as NEWS } from './news/route';

mkdirSync(join(root, 'project'), { recursive: true });
const cwd = join(realpathSync(root), 'project');
const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const [ASKS, SEEN_ASKS, OLD_ASKS, FAILED, DONE, STOPPED, RUNNING, SEEN_DONE, LOST] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const DAY = 24 * 60 * 60 * 1000;

function transcript(sessionId: string, reply: string, extra: object = { message: {} }, stop = 'end_turn') {
  const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
  mkdirSync(dir, { recursive: true });
  const { message, ...top } = extra as { message?: object };
  writeFileSync(join(dir, `${sessionId}.jsonl`), [
    { type: 'user', uuid: 'u1', sessionId, cwd, message: { role: 'user', content: 'Do it' } },
    { type: 'assistant', uuid: 'a1', sessionId, cwd, ...top, message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text: reply }], ...message } },
  ].map((l) => `${JSON.stringify(l)}\n`).join(''));
}

interface Item { kind: string; waitingFor?: string; sessionId?: string; ending?: string; unread?: boolean; caller?: string }
const items = async () => (await (await (GET as unknown as (r: Request) => Promise<Response>)(new Request('http://x/api/overview'))).json()).items as Item[];

beforeEach(() => {
  mkdirSync(join(root, 'cockpit'), { recursive: true });
  transcript(ASKS, 'Fixed.\n\nShall I commit?');
  transcript(SEEN_ASKS, 'A or B?');
  transcript(OLD_ASKS, 'A or B?');
  transcript(FAILED, 'API Error', { isApiErrorMessage: true });
  transcript(DONE, 'All done.');
  transcript(STOPPED, 'Let me look', {}, 'tool_use');
  transcript(RUNNING, 'Earlier. More?');
  transcript(SEEN_DONE, 'All done.');
  const now = Date.now();
  const at = (sessionId: string, status: string, ago: number) => ({ cwd, sessionId, status, lastActive: now - ago });
  writeFileSync(GLOBAL_STATE_FILE, JSON.stringify({ sessions: [
    at(SEEN_ASKS, 'normal', 1_000), at(ASKS, 'unread', 2_000), at(OLD_ASKS, 'normal', 2 * DAY), at(FAILED, 'unread', 3_000),
    at(DONE, 'unread', 2 * DAY), at(STOPPED, 'unread', 5_000), at(RUNNING, 'loading', 6_000), at(SEEN_DONE, 'normal', 7_000), at(LOST, 'unread', 8_000),
  ] }));
  startRun(RUNNING, cwd);
});
afterAll(() => { markRunIdle(RUNNING, 'idle'); releaseRun(RUNNING); cleanupAll(); rmSync(root, { recursive: true, force: true }); });

describe('cockpit overview', () => {
  it('sorts sessions by what they need from the user, and changes nothing', async () => {
    const before = readFileSync(GLOBAL_STATE_FILE, 'utf8');
    expect((await items()).map((i) => [i.kind, i.sessionId])).toEqual([
      ['waiting', ASKS], ['waiting', SEEN_ASKS], ['failed', FAILED], ['finished', DONE], ['stopped', STOPPED], ['unknown', LOST], ['running', RUNNING],
    ]);
    expect((await items())[0]).toMatchObject({ waitingFor: 'reply', ending: 'Shall I commit?', unread: true });
    expect(readFileSync(GLOBAL_STATE_FILE, 'utf8')).toBe(before);
  });

  it('puts open secret requests first: the run one held up, and one from outside', async () => {
    const asked = Effect.runFork(Effect.all([
      awaitSecret(RUNNING, { prompt: 'sudo password' }),
      awaitExternalSecret({ prompt: 'one-time code', caller: 'deploy' }),
    ], { concurrency: 'unbounded' }));
    await vi.waitFor(async () => expect((await items()).filter((i) => i.waitingFor === 'secret')).toHaveLength(2));
    const list = await items();
    expect(list.slice(0, 2).map((i) => i.waitingFor)).toEqual(['secret', 'secret']);
    expect(list.find((i) => i.sessionId === RUNNING)).toMatchObject({ kind: 'waiting', ending: 'sudo password' });
    expect(list.find((i) => i.caller === 'deploy')).toMatchObject({ kind: 'waiting' });
    await Effect.runPromise(Fiber.interrupt(asked));
  });

  it('lists a task that fires within a day or failed unseen, and no other', () => {
    const now = 1_000_000_000;
    const task = (o: Partial<ScheduledTask>) => taskItem({
      id: 't', cwd, tabId: 'x', sessionId: DONE, message: 'Check', type: 'interval', nextFireTime: now + 1000, paused: false, createdAt: 0, ...o,
    }, now)?.kind;
    expect(task({})).toBe('task');
    expect(task({ nextFireTime: now + 2 * DAY })).toBeUndefined();
    expect(task({ paused: true })).toBeUndefined();
    expect(task({ completed: true })).toBeUndefined();
    expect(task({ paused: true, lastResult: 'error', unread: true })).toBe('task-failed');
    expect(task({ paused: true, lastResult: 'error', unread: false })).toBeUndefined();
    expect(task({ lastResult: 'success', unread: true })).toBe('task');
  });

  it('works through the CLI, with the running terminals, bare or as `list`', async () => {
    const terminals = async () => new Response(JSON.stringify({ ok: true, data: [
      { shortId: 'abcd', running: true, command: 'npm run dev', projectCwd: cwd }, { shortId: 'efgh', running: false, command: 'ls' }] }));
    const port = await serveRoutes({ 'GET /api/overview': GET, 'POST /api/terminal/list': terminals });
    const bare = await runCli(['overview'], { port });
    expect(bare).toMatchObject({ code: 0, stderr: '# 8 items: 2 waiting · 1 failed · 1 finished · 1 stopped · 1 unknown · 1 running · 1 terminal\n' });
    const lines = bare.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(new RegExp(`^waiting {6}${ASKS}  .*  — reply: Shall I commit\\?$`));
    expect(lines[1]).toContain('(seen)');
    expect(lines[7]).toBe(`terminal     abcd  -                 npm run dev  ${cwd}`);
    expect((await runCli(['overview', 'list'], { port })).stdout).toBe(bare.stdout);
    expect(JSON.parse((await runCli(['overview', '--json'], { port })).stdout)).toMatchObject({ total: 8 });
    expect((await runCli(['overview', 'nope'], { port })).code).toBe(2);
    const empty = await serveRoutes({ 'GET /api/overview': async () => new Response('{"items":[]}'), 'POST /api/terminal/list': async () => new Response('{"ok":true,"data":[]}') });
    expect((await runCli(['overview'], { port: empty })).code).toBe(1);
  }, 60_000);

  it('`wait` tells what is unseen at once, then blocks until something new happens', async () => {
    const port = await serveRoutes({ 'GET /api/overview/news': NEWS });
    const first = await runCli(['overview', 'wait'], { port });
    expect(first.code).toBe(0);
    expect(first.stderr).toContain('# 5 new items: 1 waiting · 1 failed · 1 finished · 1 stopped · 1 unknown\n');
    expect(first.stdout).not.toContain(SEEN_ASKS);
    const next = /^next {2}cockpit (overview wait --since [0-9a-f]{8})$/m.exec(first.stderr)![1].split(' ');
    const none = await runCli([...next, '--budget', '0', '--json'], { port });
    expect(none.code).toBe(1);
    expect(JSON.parse(none.stdout)).toMatchObject({ items: [], cursor: next.at(-1) });

    const waiting = runCli([...next, '--budget', '20'], { port, timeoutMs: 25_000 });
    const asked = Effect.runFork(awaitSecret(RUNNING, { prompt: 'Deploy?', question: {} }));
    const told = await waiting;
    expect(told.stdout).toMatch(new RegExp(`^waiting {6}${RUNNING}  .*  — ask: Deploy\\?\n$`));
    await Effect.runPromise(Fiber.interrupt(asked));
  }, 60_000);

  it('`wait` outlives a server that stops answering, but not a request it rejects', async () => {
    let calls = 0;
    const flaky = async (req: Request) => (++calls === 1 ? new Response('{"error":"restarting"}', { status: 503 }) : (NEWS as unknown as (r: Request) => Promise<Response>)(req));
    const r = await runCli(['overview', 'wait', '--budget', '20'], { port: await serveRoutes({ 'GET /api/overview/news': flaky }) });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('retrying');
    const port = await serveRoutes({ 'GET /api/overview/news': NEWS });
    for (const argv of [['wait', '--kind', 'nope'], ['wait', '--budget', 'x'], ['wait', '--what'], ['list', '--since', 'x']]) {
      expect((await runCli(['overview', ...argv], { port })).code, argv.join(' ')).toBe(2);
    }
  }, 60_000);

  it('`wait` does not start Cockpit again when the user stops it meanwhile', async () => {
    const server = createServer((_req, res) => {
      res.setHeader('connection', 'close');
      res.end('{"items":[],"cursor":"c0ffee00","forgotten":false}', () => server.close());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const r = await runCli(['overview', 'wait', '--budget', '8'], { port: (server.address() as AddressInfo).port, timeoutMs: 20_000 });
    expect(r.code).toBe(3);
    expect(r.stderr.match(/retrying/g)).toHaveLength(1);
    expect(r.stderr).not.toContain('starting one');
  }, 30_000);
});
