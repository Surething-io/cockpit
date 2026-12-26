/** Global Console aliases round-trip through the real CLI, API and isolated data directory. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getGlobalAliasesPath } from '@cockpit/shared-utils';
import { cleanupAll, runCli, serveRoutes, startStub } from './cliHarness';

const file = getGlobalAliasesPath();
let port: number;
let GET: (req: Request) => Promise<Response>;
let POST: (req: Request) => Promise<Response>;
const run = (...args: string[]) => runCli(['alias', ...args], { port, env: { COCKPIT_PORT: String(port), COCKPIT_NO_AUTOSTART: '1' } });
beforeAll(async () => {
  ({ GET, POST } = await import('../packages/feature/console/src/server/api/terminal/aliases'));
  port = await serveRoutes({ 'GET /api/terminal/aliases': GET, 'POST /api/terminal/aliases': POST });
}, 30_000);
beforeEach(() => rmSync(file, { force: true, recursive: true }));
afterAll(cleanupAll);

it('uses defaults, rejects duplicate add, and preserves other entries through add, set and rm', async () => {
  const listed = await run('list', '--json');
  expect(listed.code, listed.stderr).toBe(0);
  expect(JSON.parse(listed.stdout)).toMatchObject({ version: 1, total: 4, truncated: false, next: null, aliases: [{ name: 'll', command: 'ls -la' }, { name: 'gs', command: 'git status' }, { name: 'gp', command: 'git pull' }, { name: 'gc', command: 'git commit' }] });
  expect(existsSync(file)).toBe(false);
  const command = 'bash ~/scripts/gclone.sh';
  expect((await run('add', 'gclone', command)).code).toBe(0);
  const saved = readFileSync(file, 'utf8');
  expect(JSON.parse(saved)).toMatchObject({ gs: 'git status', gclone: command });
  expect((await run('add', 'gclone', 'wrong')).code).toBe(2);
  expect(readFileSync(file, 'utf8')).toBe(saved);
  expect(JSON.parse((await run('set', 'gclone', command + ' --shallow', '--json')).stdout)).toMatchObject({ success: true, previous: command, command: command + ' --shallow' });
  const removed = await run('rm', 'gclone', '--json');
  expect(removed.code, removed.stderr).toBe(0);
  expect(JSON.parse(removed.stdout).previous).toBe(command + ' --shallow');
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ll: 'ls -la', gs: 'git status', gp: 'git pull', gc: 'git commit' });
}, 20_000);

it('shares UI data, preserves complete commands without execution, and handles prototype names', async () => {
  const marker = join(process.env.COCKPIT_HOME!, 'must-not-exist');
  const command = `  printf '%s\\n' "$1" 'two words'; $(touch "${marker}")\n# \\ tail  `;
  const res = await POST(new Request('http://x/api/terminal/aliases', { method: 'POST', body: JSON.stringify({ aliases: { ui: 'echo from UI' } }) }));
  expect(res.status).toBe(200);
  expect((await run('add', 'gclone', command)).code).toBe(0);
  expect((await run('add', '__proto__', 'echo safe')).code).toBe(0);
  expect((await run('set', '__proto__', command)).code).toBe(0);
  const data = await (await GET(new Request('http://x/api/terminal/aliases'))).json();
  expect(data.aliases).toEqual({ ui: 'echo from UI', gclone: command, ['__proto__']: command });
  const listed = await run('list', '--json');
  expect(JSON.parse(listed.stdout).aliases).toContainEqual({ name: 'gclone', command });
  expect(existsSync(marker)).toBe(false);
  expect((await run('list')).stdout.trim().split('\n')).toHaveLength(3);
}, 20_000);

it('rejects illegal arguments and missing aliases without changing storage', async () => {
  for (const args of [['wat'], ['list', 'extra'], ['add'], ['add', 'x'], ['add', 'x', 'echo', 'extra'], ['add', '', 'echo'], ['add', 'two words', 'echo'], ['add', 'x', '  '], ['set', 'missing', 'echo'], ['rm', 'missing'], ['rm'], ['list', '--unknown']]) {
    const result = await run(...args);
    expect(result.code, args.join(' ')).toBe(2);
    expect(existsSync(file)).toBe(false);
  }
  writeFileSync(file, '{}');
  for (const json of [[], ['--json']]) expect((await run('list', ...json)).code).toBe(1);
}, 20_000);

it('does not replace corrupt or unreadable storage with defaults, and reports write failures', async () => {
  for (const content of ['{bad', 'null', '[]', '{"x":5}']) {
    writeFileSync(file, content);
    for (const args of [['list'], ['add', 'x', 'echo']]) expect((await run(...args)).code).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe(content);
  }
  rmSync(file);
  mkdirSync(file);
  expect((await run('add', 'x', 'echo')).code).toBe(3);
  rmSync(file, { recursive: true });
  const { port: failed } = await startStub(hit => hit.method === 'GET' ? { body: { aliases: {} } } : { status: 500, body: { error: 'write failed' } });
  expect((await runCli(['alias', 'add', 'x', 'echo', '--json'], { port: failed })).code).toBe(3);
}, 20_000);

it('rejects invalid UI maps and malformed server responses without saving them', async () => {
  for (const aliases of [null, [], 'echo', { x: 5 }]) {
    const response = await POST(new Request('http://x/api/terminal/aliases', { method: 'POST', body: JSON.stringify({ aliases }) }));
    expect(response.status).toBe(400);
    expect(existsSync(file)).toBe(false);
    const { port: stub, hits } = await startStub(() => ({ body: { aliases } }));
    expect((await runCli(['alias', 'add', 'x', 'echo'], { port: stub })).code).toBe(3);
    expect(hits.map(hit => hit.method)).toEqual(['GET']);
  }
}, 20_000);

it('uses shared confirmation and write identity before changing aliases', async () => {
  for (const approved of [false, true]) {
    const { port: stub, hits } = await startStub(hit => {
      if (hit.url === '/api/ask') return { body: { outcome: 'submitted', value: approved ? 'yes' : 'no' } };
      if (hit.method === 'GET') return { body: { aliases: {} } };
      return { body: { success: true } };
    });
    const result = await runCli(['alias', 'add', 'x', 'echo "$1"', '--confirm', '--as', 'alias-test'], { port: stub });
    expect(result.code, result.stderr).toBe(approved ? 0 : 1);
    expect(hits[0].url).toBe('/api/ask');
    expect(hits[0].headers['x-cockpit-command']).toBeUndefined();
    expect(hits).toHaveLength(approved ? 3 : 1);
    if (approved) expect(hits[2].headers).toMatchObject({ 'x-cockpit-command': 'alias add', 'x-cockpit-caller': 'alias-test' });
  }
}, 20_000);
