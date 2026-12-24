/** `cockpit session <id> rename / fork / context / prs`, against the real handlers. */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-session-edits-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  return dir;
});

import { CLAUDE_PROJECTS_DIR, encodePath } from '@cockpit/shared-utils';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { POST as title } from '../session-title/route';
import { POST as context } from '../session-context/route';
import { POST as pullRequests } from '../session-pull-requests/route';
import { POST as read } from '../session-by-path/route';
import { POST as fork } from './[sessionId]/fork/route';

const ID = '00000001-0000-4000-8000-000000000000';
mkdirSync(join(root, 'proj'), { recursive: true });
const cwd = join(realpathSync(root), 'proj');
const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
const PR = 'https://github.com/acme/shop/pull/7';

const entry = (uuid: string, parentUuid: string | null, type: string, content: unknown) =>
  JSON.stringify({ type, uuid, parentUuid, sessionId: ID, cwd, timestamp: '2026-12-01T10:00:00.000Z', message: { role: type, content } });

beforeEach(() => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ID}.jsonl`), [
    entry('u1', null, 'user', 'first question'),
    entry('a1', 'u1', 'assistant', [{ type: 'text', text: 'first answer' }]),
    entry('u2', 'a1', 'user', 'second question'),
    entry('a2', 'u2', 'assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'gh pr create --title "Retry"' } }]),
    entry('r2', 'a2', 'user', [{ type: 'tool_result', tool_use_id: 't1', content: PR }]),
    entry('u3', 'r2', 'user', 'third question'),
    entry('a3', 'u3', 'assistant', [{ type: 'text', text: 'third answer' }]),
  ].join('\n') + '\n');
});
afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

type Dynamic = (req: Request, ctx: { params: Promise<{ sessionId: string }> }) => Promise<Response>;
const serve = () => serveRoutes({
  'POST /api/session-title': title,
  'POST /api/session-context': context,
  'POST /api/session-pull-requests': pullRequests,
  'POST /api/session-by-path': read,
  [`POST /api/session/${ID}/fork`]: (req: Request) => (fork as unknown as Dynamic)(req, { params: Promise.resolve({ sessionId: ID }) }),
});
const run = async (...argv: string[]) => runCli(['session', ID, ...argv], { port: await serve() });
const forked = (stdout: string) => readFileSync(join(dir, `${/^forked {2}(\S+)/.exec(stdout)![1]}.jsonl`), 'utf8');

describe('cockpit session <id> …', () => {
  it('read numbers every turn, whichever page they are on', async () => {
    const all = await run('read');
    expect(all.stdout.match(/══ turn \d+/g)).toEqual(['══ turn 1', '══ turn 2', '══ turn 3']);
    const last = await run('read', '--turns', '1');
    expect(last.stdout).toContain('══ turn 3');
    expect(last.stdout).not.toContain('══ turn 1');
    const page = JSON.parse((await run('read', '--turns', '2', '--json')).stdout);
    expect(page.messages.map((m: { turn: number }) => m.turn)).toEqual([2, 2, 3, 3]);
  });

  it('reads only the selected message from an older page and rejects a stale reference', async () => {
    const page = await run('read', '--before', '1', '--json');
    const [user, reply] = JSON.parse(page.stdout).messages;
    expect(reply.messageRef).toBeTruthy();
    const command = ['read', '--message', reply.messageRef];
    expect(await run(...command)).toMatchObject({ code: 0, stdout: 'first answer' });
    expect(JSON.parse((await run('read', '--message', user.messageRef, '--json')).stdout))
      .toMatchObject({ sessionId: ID, role: 'user', content: 'first question', messageRef: user.messageRef });
    expect(await run(...command, '--turns', '1')).toMatchObject({ code: 2, stdout: '' });

    const file = join(dir, `${ID}.jsonl`);
    writeFileSync(file, readFileSync(file, 'utf8').replace('first answer', 'different answer'));
    expect(await run(...command)).toMatchObject({ code: 2, stdout: '' });
  });

  it('fork copies up to the turn read named, that turn alone, or everything', async () => {
    const upTo = await run('fork', '--turn', '2');
    expect(upTo.code, upTo.stderr).toBe(0);
    expect(forked(upTo.stdout)).toContain('first question');
    expect(forked(upTo.stdout)).toContain('second question');
    expect(forked(upTo.stdout)).not.toContain('third question');
    expect(upTo.stderr).toContain('/project?cwd=');

    const only = forked((await run('fork', '--turn', '2', '--only')).stdout);
    expect(only).toContain('second question');
    expect(only).not.toContain('first question');
    expect(only).not.toContain('third question');

    expect(forked((await run('fork')).stdout)).toContain('third question');
  });

  it('fork refuses a turn that is not there, and --only without one', async () => {
    const none = await run('fork', '--turn', '9');
    expect(none).toMatchObject({ code: 2, stdout: '' });
    expect(none.stderr).toContain('turns 1-3');
    expect(await run('fork', '--turn', '0')).toMatchObject({ code: 2 });
    expect(await run('fork', '--only')).toMatchObject({ code: 2 });
  });

  it('rename sets the title from the id alone, and --default gives the automatic one back', async () => {
    const named = await run('rename', 'Checkout retries');
    expect(named).toMatchObject({ code: 0, stdout: `renamed  ${ID}  Checkout retries\n` });
    expect((await run('read', '--turns', '1')).stdout).toMatch(/^Checkout retries/);
    expect((await run('rename', '--default')).stdout).toContain('first question');
    for (const bad of [['rename'], ['rename', 'two', 'words'], ['rename', 'x', '--default'], ['rename', 'ask @bob']]) {
      expect((await run(...bad)).code, bad.join(' ')).toBe(2);
    }
  });

  it('context says how much, never what is in it', async () => {
    const r = await run('context', '--json');
    expect(r.code, r.stderr).toBe(0);
    const doc = JSON.parse(r.stdout);
    expect(doc).toMatchObject({ sessionId: ID, engine: 'claude' });
    expect(doc.categories.length).toBeGreaterThan(0);
    for (const c of doc.categories) { expect(c.items).toBeUndefined(); expect(typeof c.itemCount).toBe('number'); }
    expect((await run('context')).stdout).toMatch(/^claude .* tokens/);
  });

  it('prs lists what the session opened', async () => {
    expect((await run('prs')).stdout).toBe(`${PR}  2026-12-01  Retry\n`);
  });

  it('a session nobody has is exit 2', async () => {
    const r = await runCli(['session', '00000009-0000-4000-8000-000000000000', 'rename', 'x'], { port: await serve() });
    expect(r.code).toBe(2);
  });
});
