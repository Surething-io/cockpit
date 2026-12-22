/**
 * `cockpit task` covers every setting of a task (PDR-0006): one session, one
 * schedule, the prompt, engine and model, and the session's "No history
 * context" toggle — and `show` reads one task back in full.
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupAll, runCli, startStub } from './cliHarness';

afterEach(cleanupAll);

const id = 'task-1-probe';

it('sends the No history context toggle on add and edit, and refuses contradictions before any request', async () => {
  const { port, hits } = await startStub();
  const add = ['task', 'add', '--cron', '0 9 * * 1-5', '--prompt', 'Read TASK.md', '--engine', 'codex', '--cwd', '/tmp', '--no-history'];
  expect((await runCli(add, { port })).code).toBe(0);
  expect(JSON.parse(hits[0].body)).toMatchObject({ type: 'cron', cron: '0 9 * * 1-5', engine: 'codex', noHistory: true });
  expect((await runCli(['task', 'add', '--in', '1h', '--prompt', 'x', '--engine', 'codex', '--cwd', '/tmp'], { port })).code).toBe(0);
  expect(JSON.parse(hits[1].body)).not.toHaveProperty('noHistory');

  const edit = (...args: string[]) => runCli(['task', id, 'edit', ...args], { port });
  expect((await edit('--with-history')).code).toBe(0);
  expect(JSON.parse(hits[2].body)).toEqual({ id, action: 'update', fields: { noHistory: false } });
  expect((await edit('--no-history')).code).toBe(0);
  expect(JSON.parse(hits[3].body).fields).toEqual({ noHistory: true });

  for (const bad of [
    ['task', id, 'edit', '--no-history', '--with-history'],
    ['task', id, 'edit', '--session', 'other', '--engine', 'codex'],
    ['task', id, 'edit', '--engine', 'codex'],
    ['task', id, 'edit', '--model', 'm'],
    ['task', 'add', '--in', '1h', '--prompt', 'x', '--engine', 'codex', '--cwd', '/tmp', '--with-history'],
  ]) expect((await runCli(bad, { port })).code, bad.join(' ')).toBe(2);
  expect(hits).toHaveLength(4);
});

it('moves a task onto another session; the server looks the session up', async () => {
  const { port, hits } = await startStub();
  const edit = (...args: string[]) => runCli(['task', id, 'edit', ...args], { port });
  expect((await edit('--session', 'chat-2')).code).toBe(0);
  expect(JSON.parse(hits[0].body)).toEqual({ id, action: 'update', fields: { sessionId: 'chat-2' } });
  const cwd = join(tmpdir(), 'p'); // drive-qualified on Windows, where the CLI may run on another drive
  expect((await edit('--session', 'chat-2', '--cwd', cwd)).code).toBe(0);
  expect(JSON.parse(hits[1].body).fields).toEqual({ sessionId: 'chat-2', cwd });
});

it('shows one task with its prompt in full, and exits 1 for an id it does not see', async () => {
  const task = {
    id, type: 'cron', cron: '0 9 * * *', timeZone: 'Asia/Shanghai', cwd: '/tmp/tasks/daily', tabId: 'cli',
    sessionId: 's1', engine: 'codex', model: 'm', message: '', taskFile: '/tmp/tasks/daily/TASK.md',
    resolvedPrompt: 'Read and follow:\n- /tmp/tasks/daily/TASK.md', noHistory: true,
    nextFireTime: Date.UTC(2026, 11, 22, 1), paused: false, createdAt: 1,
  };
  const { port } = await startStub((hit) => hit.method === 'GET' ? { body: { tasks: [task] } } : undefined);
  const shown = await runCli(['task', id, 'show'], { port });
  expect(shown.code, shown.stderr).toBe(0);
  expect(shown.stdout).toContain('cron 0 9 * * * Asia/Shanghai');
  expect(shown.stdout).toContain('codex (m)   session s1 · no history context');
  expect(shown.stdout).toContain('  prompt:\n    Read and follow:\n    - /tmp/tasks/daily/TASK.md');
  expect(JSON.parse((await runCli(['task', id, 'show', '--json'], { port })).stdout).task.noHistory).toBe(true);
  const missing = await runCli(['task', 'task-2-gone', 'show'], { port });
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain('cockpit task list');
});

it('reports a refused pause or resume of a finished task as rejected, with the server\'s reason', async () => {
  const reason = 'Invalid state: the task has finished; set a new schedule with edit (--in / --every / --cron) instead';
  const { port } = await startStub(() => ({ status: 400, body: { error: reason, tag: 'ValidationError' } }));
  for (const verb of ['pause', 'resume']) {
    const r = await runCli(['task', id, verb], { port });
    expect(r.code, verb).toBe(2);
    expect(r.stderr).toContain('set a new schedule with edit');
  }
});
