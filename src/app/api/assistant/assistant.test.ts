import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect, Fiber } from 'effect';
import { afterAll, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-assistant-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  return dir;
});

import { CLAUDE_PROJECTS_DIR, encodePath } from '@cockpit/shared-utils';
import { awaitSecret } from '@cockpit/feature-agent/server/secretRequests';
import { markRunIdle, releaseRun, startRun } from '@cockpit/feature-agent/server/sessionRunHub';
import { globalStateClients } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { GET, POST } from './route';

mkdirSync(join(root, 'project'), { recursive: true });
mkdirSync(join(root, 'cockpit'), { recursive: true });
const cwd = join(realpathSync(root), 'project');
const [A, B, GONE] = [1, 2, 3].map((n) => `0000000${n}-0000-4000-8000-000000000000`);
const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
mkdirSync(dir, { recursive: true });
for (const sessionId of [A, B]) {
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId, cwd, message: { role: 'user', content: 'Hi' } })}\n`);
}

type Handler = (r: Request) => Promise<Response>;
const state = async () => (await (GET as unknown as Handler)(new Request('http://x/api/assistant'))).json();
const post = (body: object) => (POST as unknown as Handler)(new Request('http://x/api/assistant', { method: 'POST', body: JSON.stringify(body) }));

const sent: string[] = [];
const client = { readyState: 1, send: (d: string) => { sent.push(d); } };
globalStateClients.add(client as never);
afterAll(() => { globalStateClients.delete(client as never); rmSync(root, { recursive: true, force: true }); });

describe('the assistant session', () => {
  it('is one mark: moved by marking another, removed only from the session that has it', async () => {
    expect(await state()).toEqual({ session: null, asking: false });
    expect(await (await post({ sessionId: A, cwd, marked: true })).json()).toEqual({ session: { cwd, sessionId: A } });
    expect(sent.join('')).toContain('assistant-changed');
    await post({ sessionId: B, marked: true });
    expect((await state()).session).toEqual({ cwd, sessionId: B });
    await post({ sessionId: A, cwd, marked: false });
    expect((await state()).session).toEqual({ cwd, sessionId: B });
    rmSync(join(dir, `${B}.jsonl`));
    await post({ sessionId: B, cwd, marked: false });
    expect(await state()).toEqual({ session: null, asking: false });
  });

  it('refuses a session that does not exist and a malformed request', async () => {
    expect((await post({ sessionId: GONE, cwd, marked: true })).status).toBe(404);
    expect((await post({ sessionId: A })).status).toBe(400);
    expect((await post({ marked: true })).status).toBe(400);
    expect((await state()).session).toBeNull();
  });

  it('says when it waits on a card, and tells the windows when that starts and ends', async () => {
    await post({ sessionId: A, cwd, marked: true });
    startRun(A, cwd);
    sent.length = 0;
    const asked = Effect.runFork(awaitSecret(A, { prompt: 'Go on?', question: {} }));
    await vi.waitFor(async () => expect((await state()).asking).toBe(true));
    await Effect.runPromise(Fiber.interrupt(asked));
    expect((await state()).asking).toBe(false);
    expect(sent.filter((m) => m.includes('secret-requests-changed'))).toHaveLength(2);
    markRunIdle(A, 'idle');
    releaseRun(A);
  });
});
