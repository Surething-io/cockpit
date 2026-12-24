import { afterAll, beforeAll, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_PROJECTS_DIR, CODEX_SESSIONS_DIR } from '@cockpit/shared-utils';
import { encodePath } from '@cockpit/shared-utils/encodePath';
import { cleanupAll, runCli, serveRoutes } from './cliHarness';

const cwd = join(realpathSync(process.env.HOME!), 'workspace');
const claude = '11111111-1111-4111-8111-111111111111';
const codex = '22222222-2222-4222-8222-222222222222';
const dir = join(CLAUDE_PROJECTS_DIR, encodePath(cwd));
const stamp = (n: number) => '2026-08-02T12:34:0' + n + 'Z';
const rows = (...items: object[]) => items.map((item, i) => JSON.stringify({ timestamp: stamp(i), ...item }) + '\n').join('');
const turn = (role: string, content: unknown) => ({ type: role, cwd, message: { role, content } });
const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const input = { command: "cat <<'EOF'\n" + 'x'.repeat(400) + '\nNeedle\nEOF\n', link: '/literal' };
const output = 'output-only-' + 'z'.repeat(20_000);
let port: number;
const run = (id: string, ...args: string[]) => runCli(['session', id, 'tools', ...args], { port, cwd });

beforeAll(async () => {
  const { POST } = await import('../packages/feature/agent/src/server/api/session-by-path');
  port = await serveRoutes({ 'POST /api/session-by-path': POST });
  mkdirSync(cwd, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, claude + '.jsonl'), rows(
    turn('user', 'prompt-only'),
    turn('assistant', [tool('first', 'Bash', input)]),
    turn('user', [{ type: 'tool_result', tool_use_id: 'first', content: output }]),
    turn('assistant', [tool('nested', 'Custom', { args: [{ text: 'needle' }] }),
      tool('second', 'Bash', { command: 'echo needle' })]),
    turn('user', [{ type: 'tool_result', tool_use_id: 'second', content: 'failed', is_error: true }]),
    turn('user', 'another turn'),
    turn('assistant', [tool('last', 'Bash', { command: 'echo NEEDLE' })]),
  ));
  const day = join(CODEX_SESSIONS_DIR, '2026', '08', '02');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-2026-08-02T00-00-00-' + codex + '.jsonl'), rows(
    { type: 'session_meta', payload: { id: codex, cwd } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run tests' }] } },
    { type: 'event_msg', payload: { type: 'item_completed', item: {
      type: 'command_execution', id: 'exec-1', command: 'npm test', aggregated_output: 'ok', exit_code: 0,
    } } },
  ));
}, 30_000);
afterAll(cleanupAll);

it('pages matching inputs in reverse order, with per-call timestamps and an inclusive turn bound', async () => {
  const args = ['--name', 'bash', '--query', 'NEEDLE', '--before', '1', '--limit', '1', '--json'];
  const first = await run(claude, ...args);
  expect(first.code, first.stderr).toBe(0);
  expect(JSON.parse(first.stdout)).toMatchObject({
    total: 2, totalTurns: 2, truncated: true, next: { offset: 1 },
    calls: [{ turn: 1, toolId: 'second', timestamp: stamp(3), isError: true }],
  });
  const next = await run(claude, ...args, '--offset', '1');
  const page = JSON.parse(next.stdout);
  expect(page).toMatchObject({ total: 2, truncated: false, calls: [{ toolId: 'first', timestamp: stamp(1) }] });
  expect(page.calls[0].preview).toContain('Needle');
  expect(next.stdout).not.toContain('output-only');
  expect(next.stdout).not.toContain('x'.repeat(200));
  const ref = page.calls[0].toolRef;
  const detail = JSON.parse((await run(claude, '--ref', ref, '--json')).stdout);
  expect(detail.input).toEqual(input);
  expect(detail).not.toHaveProperty('result');
  expect((await run(claude, '--ref', ref, '--result')).stdout).toBe(output);
}, 20_000);

it('matches nested values but never prompts, tool outputs or argument keys', async () => {
  const list = JSON.parse((await run(claude, '--query', 'needle', '--json')).stdout);
  expect(list.calls.map((call: {toolId: string}) => call.toolId)).toEqual(['last', 'second', 'nested', 'first']);
  expect((await run(claude, '--ref', list.calls[0].toolRef, '--result')).code).toBe(1);
  for (const q of ['output-only', 'prompt-only', 'command']) expect((await run(claude, '--query', q)).code).toBe(1);
}, 20_000);

it('uses the same normalized Codex tools as session read', async () => {
  const result = await run(codex, '--name', 'Bash', '--json');
  expect(result.code, result.stderr).toBe(0);
  const data = JSON.parse(result.stdout);
  expect(data).toMatchObject({ total: 1, calls: [{ toolId: 'exec-1', timestamp: stamp(2), exitCode: 0, preview: 'npm test' }] });
  expect((await run(codex, '--ref', data.calls[0].toolRef, '--result')).stdout).toBe('ok');
}, 20_000);

it('rejects ambiguous or malformed selectors', async () => {
  for (const args of [['--limit', '101'], ['--before', '-1'], ['--result'], ['--ref', 'bad'], ['--ref', 'x', '--name', 'Bash']]) {
    expect((await run(claude, ...args)).code).toBe(2);
  }
}, 20_000);

it('keeps references across appends and rejects a replacement at the same position', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  const file = join(dir, id + '.jsonl');
  const history = (command: string) => rows(turn('user', 'run'), turn('assistant', [tool('same', 'Bash', { command })]));
  writeFileSync(file, history('old'));
  const ref = JSON.parse((await run(id, '--json')).stdout).calls[0].toolRef;
  appendFileSync(file, rows(turn('user', [{ type: 'tool_result', tool_use_id: 'same', content: 'ready' }])));
  expect((await run(id, '--ref', ref, '--result')).stdout).toBe('ready');
  writeFileSync(file, history('replacement'));
  const stale = await run(id, '--ref', ref);
  expect(stale.code).not.toBe(0);
  expect(stale.stdout).not.toContain('replacement');
}, 20_000);
