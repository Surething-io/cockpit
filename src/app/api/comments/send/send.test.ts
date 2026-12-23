/** `cockpit comment send` and `cockpit session <id> send --queue` against the real handlers; only the engine is fake. */
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? '/tmp'}/cockpit-comment-send-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${root}/cockpit`;
  process.env.HOME = `${root}/home`;
  process.env.USERPROFILE = `${root}/home`;
  return { root, dispatched: [] as Array<{ sessionId?: string; cwd?: string; prompt: string; inject?: boolean }>, refuse: false, whileSending: null as null | (() => Promise<unknown>) };
});
vi.mock('@cockpit/feature-agent/server/engines/orchestrator', () => ({
  dispatchChat: async (_spec: unknown, body: (typeof env.dispatched)[number]) => {
    if (env.refuse) return { ok: false, status: 409, error: 'the session is busy' };
    env.dispatched.push(body);
    await env.whileSending?.();
    return { ok: true, runKey: body.sessionId, sessionId: body.sessionId };
  },
}));

import { encodePath } from '@cockpit/shared-utils/encodePath';
import { releaseRun, requestStop, startRun } from '@cockpit/feature-agent/server/sessionRunHub';
import { editQueue, getQueueView, resetQueuesForTest, setQueueDispatcher } from '@cockpit/feature-agent/server/sessionQueue';
import { cleanupAll, runCli, serveRoutes } from '../../../../../constraints/cliHarness';
import { GET as LIST, POST as ADD, PUT as EDIT } from '../route';
import { POST as SEND } from './route';
import { POST as DELEGATE } from '../../sessions/delegate/route';
import { GET as STATUS } from '../../sessions/status/route';

mkdirSync(join(env.root, 'proj/src'), { recursive: true });
mkdirSync(join(env.root, 'other'), { recursive: true });
const cwd = join(realpathSync(env.root), 'proj');
const other = join(realpathSync(env.root), 'other');
writeFileSync(join(cwd, 'src/a.ts'), 'one\ntwo\nthree\n');
writeFileSync(join(cwd, 'src/b.ts'), 'bee\n');

const HERE = '11111111-1111-4111-8111-111111111111';
const THERE = '22222222-2222-4222-8222-222222222222';
for (const [dir, id] of [[cwd, HERE], [other, THERE]]) {
  const store = join(process.env.HOME!, '.claude/projects', encodePath(dir));
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, `${id}.jsonl`), [
    { type: 'user', sessionId: id, cwd: dir, message: { role: 'user', content: 'hello' } },
    { type: 'assistant', sessionId: id, cwd: dir, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'OLD ANSWER' }] } },
  ].map((line) => JSON.stringify(line) + '\n').join(''));
}

const commentsFile = { reset: () => rmSync(process.env.COCKPIT_HOME!, { recursive: true, force: true }) };
beforeEach(() => {
  commentsFile.reset();
  env.dispatched.length = 0;
  env.refuse = false;
  env.whileSending = null;
  resetQueuesForTest();
  setQueueDispatcher(async (_spec, body) => {
    env.dispatched.push(body as (typeof env.dispatched)[number]);
    return { ok: true, runKey: body.sessionId!, sessionId: body.sessionId! };
  });
});
afterAll(() => { cleanupAll(); rmSync(env.root, { recursive: true, force: true }); });

const run = async (...argv: string[]) => runCli(argv, {
  port: await serveRoutes({
    'GET /api/comments': LIST, 'POST /api/comments': ADD, 'POST /api/comments/send': SEND,
    'POST /api/sessions/delegate': DELEGATE, 'GET /api/sessions/status': STATUS,
  }),
  cwd,
});
const add = async (place: string, text: string) => {
  const r = await run('comment', 'add', place, text, '--json');
  expect(r.code, r.stderr).toBe(0);
  return JSON.parse(r.stdout).comment.id as string;
};
const left = async () => (JSON.parse((await run('comment', 'list', '--json')).stdout).comments as Array<{ id: string }>).map((c) => c.id);

describe('cockpit comment send', () => {
  it('sends every comment with its code and the request, and keeps them', async () => {
    const ids = [await add('src/a.ts:2-3', 'Handle null'), await add('src/b.ts:1', 'Rename')];
    const r = await run('comment', 'send', HERE, '--prompt', 'Fix these');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain(`sent  2 comments to ${HERE}\n`);
    expect(r.stdout).toMatch(new RegExp(`cockpit session ${HERE} wait --input \\S+`));
    expect(env.dispatched).toHaveLength(1);
    expect(env.dispatched[0]).toMatchObject({ sessionId: HERE, inject: true });
    expect(env.dispatched[0].prompt).toContain([
      'Here are my annotated comments and references:', '',
      '[1] src/a.ts:2-3', '```', 'two\nthree', '```', 'Note: Handle null', '',
      '[2] src/b.ts:1-1', '```', 'bee', '```', 'Note: Rename',
      'Fix these',
    ].join('\n'));
    expect(await left()).toEqual(ids);
  });

  it('--clear deletes the ones sent, never another', async () => {
    const [a, b, c] = [await add('src/a.ts:1', 'A'), await add('src/a.ts:2', 'B'), await add('src/b.ts:1', 'C')];
    const byId = await run('comment', 'send', HERE, b, '--clear');
    expect(byId.stdout).toContain(`sent  1 comment to ${HERE}, and deleted them`);
    expect(env.dispatched[0].prompt).toContain('Note: B');
    expect(env.dispatched[0].prompt).not.toMatch(/Note: [AC]/);
    expect(await left()).toEqual([a, c]);
    expect((await run('comment', 'send', HERE, '--file', 'src/b.ts', '--clear')).code).toBe(0);
    expect(await left()).toEqual([a]);
  });

  it('--clear keeps a comment edited while it was being sent', async () => {
    const [a, b] = [await add('src/a.ts:1', 'A'), await add('src/a.ts:2', 'B')];
    env.whileSending = () => (EDIT as unknown as (r: Request) => Promise<Response>)(new Request('http://x/api/comments', {
      method: 'PUT', body: JSON.stringify({ cwd, id: b, content: 'B, and more' }),
    }));
    const r = await run('comment', 'send', HERE, '--clear');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('deleted 1; the others were changed meanwhile and stay');
    expect(await left()).toEqual([b]);
    expect(a).not.toBe(b);
  });

  it('a flag it cannot read never widens what is sent and deleted', async () => {
    const [a, b] = [await add('src/a.ts:1', 'A'), await add('src/b.ts:1', 'B')];
    for (const argv of [['--clear', '--file'], ['--file', '--clear'], ['--clear', '--fil', 'src/b.ts'], ['--clear=yes']]) {
      expect((await run('comment', 'send', HERE, ...argv)).code, argv.join(' ')).toBe(2);
    }
    expect((await run('comment', '--cwd', cwd, 'send', HERE, '--clear', '--file')).code).toBe(2);
    expect(env.dispatched).toEqual([]);
    expect(await left()).toEqual([a, b]);
    expect((await run('comment', 'send', HERE, '--file=src/b.ts', '--clear')).code).toBe(0);
    expect(await left()).toEqual([a]);
  });

  it('names files by full path to a session in another project', async () => {
    await add('src/a.ts:1', 'A');
    expect((await run('comment', 'send', THERE)).code).toBe(0);
    expect(env.dispatched[0].cwd).toBe(other);
    expect(env.dispatched[0].prompt).toContain(`[1] ${join(cwd, 'src/a.ts')}:1-1`);
  });

  it('sends and deletes nothing when it cannot do what was asked', async () => {
    expect((await run('comment', 'send', HERE)).stderr).toContain('no comments');
    const id = await add('src/a.ts:1', 'A');
    const cases: Array<[string[], string]> = [
      [[HERE, id, 'comment-0-none'], 'comment-0-none'],
      [[HERE, '--file', 'src/b.ts'], 'no comments on src/b.ts'],
      [[HERE, id, '--file', 'src/a.ts'], 'not both'],
      [['33333333-3333-4333-8333-333333333333'], '33333333'],
      [[], 'which session'],
    ];
    for (const [argv, reason] of cases) {
      const r = await run('comment', 'send', ...argv, '--clear');
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr, argv.join(' ')).toContain(reason);
    }
    env.refuse = true;
    expect((await run('comment', 'send', HERE, '--clear')).code).not.toBe(0);
    expect(env.dispatched).toEqual([]);
    expect(await left()).toEqual([id]);
  });
});

describe('a comment whose code cannot be had', () => {
  const addBare = async (filePath: string, startLine: number, endLine = startLine) => {
    const res = await (ADD as unknown as (r: Request) => Promise<Response>)(new Request('http://x/api/comments', {
      method: 'POST', body: JSON.stringify({ cwd, filePath, startLine, endLine, content: 'Old note' }),
    }));
    return (await res.json()).comment.id as string;
  };

  it('reads the lines of an older record, a blank one included', async () => {
    writeFileSync(join(cwd, 'src/blank.ts'), 'x\n\ny\n');
    await addBare('src/a.ts', 2);
    await addBare('src/blank.ts', 2);
    expect((await run('comment', 'send', HERE)).code).toBe(0);
    expect(env.dispatched[0].prompt).toContain('[1] src/a.ts:2-2\n```\ntwo\n```');
    expect(env.dispatched[0].prompt).toContain('[2] src/blank.ts:2-2\n```\n\n```');
  });

  it('stops the whole send, is named, and nothing is deleted', async () => {
    const fine = await add('src/a.ts:1', 'A');
    const gone = await addBare('src/gone.ts', 1);
    const past = await addBare('src/a.ts', 99);
    const cut = await addBare('src/a.ts', 2, 8);
    const r = await run('comment', 'send', HERE, '--clear');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${gone} (src/gone.ts:1): the file is gone`);
    expect(r.stderr).toContain(`${past} (src/a.ts:99): the file has only`);
    expect(r.stderr).toContain(`${cut} (src/a.ts:2): the file has only`);
    expect(env.dispatched).toEqual([]);
    expect(await left()).toEqual([fine, gone, past, cut]);
    expect((await run('comment', 'send', HERE, fine, '--clear')).code).toBe(0);
    expect(await left()).toEqual([gone, past, cut]);
  });
});

describe('cockpit session <id> send --queue', () => {
  const send = async (text: string) => {
    const r = await run('session', HERE, 'send', '--queue', '--prompt', text, '--json');
    expect(r.code, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const status = async (inputId: string) => JSON.parse((await run('session', HERE, 'status', '--input', inputId, '--json')).stdout);

  it('starts at once in a free session', async () => {
    expect(await send('go')).not.toHaveProperty('queued');
    expect(env.dispatched).toHaveLength(1);
    expect(env.dispatched[0].inject).toBeFalsy();
  });

  it('waits behind a running turn, and is reported as waiting', async () => {
    expect(startRun(HERE, cwd, 'busy', HERE, 'claude')).toBe(true);
    try {
      expect((await send('first')).queued).toEqual({ position: 1, paused: null });
      const second = await send('second');
      expect(second.queued).toEqual({ position: 2, paused: null });
      expect(env.dispatched).toEqual([]);
      expect(await status(second.inputId)).toMatchObject({ status: 'running', queued: { position: 2 }, lastReply: null });

      await add('src/a.ts:1', 'A');
      const comments = await run('comment', 'send', HERE, '--queue');
      expect(comments.stdout).toContain('queued (#3)');
      expect(getQueueView(HERE).items).toHaveLength(3);

      // Removed by the user: the sender is told, not left waiting on an answer that never comes.
      editQueue(HERE, { action: 'remove', id: second.inputId });
    } finally {
      requestStop(HERE);
      releaseRun(HERE);
    }
    const held = getQueueView(HERE);
    expect(held.paused?.reason).toBe('stopped');
    const paused = await status(held.items[0].id);
    expect(paused).toMatchObject({ status: 'incomplete', queued: { position: 1, paused: 'stopped' } });
    expect(paused.lastReply).toContain('resumes the queue');
    expect((await send('later')).queued).toEqual({ position: 3, paused: 'stopped' });
  });

  it('is only for an existing session', async () => {
    const res = await (DELEGATE as unknown as (r: Request) => Promise<Response>)(new Request('http://x/api/sessions/delegate', {
      method: 'POST', body: JSON.stringify({ cwd, prompt: 'x', queue: true }),
    }));
    expect(res.status).toBe(400);
  });
});
