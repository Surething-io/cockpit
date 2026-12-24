import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanupAll, runCli, serveRoutes } from './cliHarness';
import { encodePath } from '@cockpit/shared-utils/encodePath';
import { CLAUDE_PROJECTS_DIR, CODEX_SESSIONS_DIR } from '@cockpit/shared-utils';

const cwd = join(realpathSync(process.env.HOME!), 'workspace');
const claude = '11111111-1111-4111-8111-111111111111';
const codex = '22222222-2222-4222-8222-222222222222';
const timestamp = '2026-08-02T12:34:00Z';
const rows = (...items: object[]) => items.map(item => JSON.stringify({ timestamp, ...item }) + '\n').join('');
const run = (...args: string[]) => runCli(['session', 'search', ...args], { port, cwd });
let port: number;

beforeAll(async () => {
  const { GET } = await import('../packages/feature/agent/src/server/api/sessions/search');
  port = await serveRoutes({ 'GET /api/sessions/search': GET });
  mkdirSync(cwd, { recursive: true });
  const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, claude + '.jsonl'), rows(
    { type: 'user', cwd, message: { content: 'Discuss src/b.ts and src/a b.ts' } },
    { type: 'assistant', message: { content: [
      { type: 'tool_use', id: '1', name: 'Edit', input: { file_path: 'src/a b.ts' } },
      { type: 'tool_use', id: '2', name: 'Write', input: { file_path: 'src/b.ts' } },
    ] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: '1', content: '' },
      { type: 'tool_result', tool_use_id: '2', is_error: true, content: 'failed' },
    ] } },
  ));
  const day = join(CODEX_SESSIONS_DIR, '2026', '08', '02');
  mkdirSync(day, { recursive: true });
  const completed = (item: object) => ({ type: 'event_msg', payload: { type: 'item_completed', item: { status: 'completed', ...item } } });
  writeFileSync(join(day, 'rollout-2026-08-02T00-00-00-' + codex + '.jsonl'), rows(
    { type: 'session_meta', payload: { id: codex, cwd } },
    completed({ type: 'FileChange', id: 'patch', changes: { [join(cwd, 'src/a b.ts')]: { type: 'add' } } }),
    completed({ type: 'CommandExecution', id: 'cmd', exit_code: 0, cwd: pathToFileURL(cwd).href, command: ['sh', '-c', 'echo PRIVATE > src/b.ts'] }),
    completed({ type: 'FileChange', id: 'bad', status: 'failed', changes: { 'failed.ts': {} } }),
  ));
}, 30_000);
afterAll(cleanupAll);

describe('Session file search through the real CLI and route', () => {
  it('finds tools independently of text, counts distinct paths and pages by session', async () => {
    const args = ['--changed-file', 'src/a b.ts', '--changed-file', join(cwd, 'src/b.ts'), '--changed-file', './src/b.ts', '--limit', '1'];
    const first = await run(...args, '--json');
    expect(first.code, first.stderr).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({
      total: 2, truncated: true, changedFiles: ['src/a b.ts', 'src/b.ts'],
      results: [{ sessionId: codex, matchCount: 2, editCount: 1, evidence: [
        { path: 'src/a b.ts', tool: 'ApplyPatch' }, { path: 'src/b.ts', tool: 'Bash', inferred: true },
      ] }],
    });
    expect(first.stdout).not.toContain('PRIVATE');
    const second = await run(...args, '--long', '--offset', '1');
    expect(second.stdout).toContain(claude);
    expect(second.stdout).toContain('files 1/2');
    expect(second.stdout).toContain('[edit] Edit src/a b.ts');
    expect(second.stdout).toContain('http://');
    expect(second.stdout).not.toContain('[edit] Write src/b.ts');
  }, 20_000);

  it('rejects mixed searches and paths outside the project, and filters by operation time', async () => {
    expect((await run('--changed-file', '../a.ts')).code).toBe(2);
    expect((await run('--changed-file', 'a.ts', 'topic')).code).toBe(2);
    expect((await run('--changed-file', 'failed.ts')).code).toBe(1);
    expect((await run('--changed-file', 'src/b.ts', '--since', '2026-08-03')).code).toBe(1);
    expect((await run('Discuss', '--json')).stdout).toContain(claude);
  }, 20_000);
});
