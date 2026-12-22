import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CoEditResponse } from '../../codeMap/projectGraph/coedit';
import type { CodeGraphCalleesResponse, CodeGraphCallersResponse, CodeGraphImpactResponse } from '../../codeMap/projectGraph/queries';
import type { FileDetailResponse, FunctionNode } from '../../../contract/codeGraph';
import type { AffectedResponse } from '../../codeMap/analytics/affected';
import type { RelatedResponse } from '../../codeMap/analytics/relatedBuilder';

const cli = path.resolve('bin/cock-codegraph.mjs');
const paths = Array.from({ length: 8000 }, (_, i) => `test/long_${'x'.repeat(100)}_${i}.test.ts`);
const symbols: FunctionNode[] = paths.map((filePath, i) => ({ filePath, startLine: i + 1, endLine: i + 2, declLine: i + 1, qualifiedName: `target${i}`, name: `target${i}`, kind: 'function' }));
let server: Server;
let port: number;
let data: unknown;
/** Answer as an index that does not cover every source file (X-Code-Index-Incomplete). */
let incomplete = false;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const plain = req.method === 'POST' && JSON.parse(body).format === 'plain';
    res.setHeader('Content-Type', plain ? 'text/plain' : 'application/json');
    if (incomplete) res.setHeader('X-Code-Index-Incomplete', '1');
    res.end(plain ? paths.join('\n') + '\n' : JSON.stringify(data));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

async function run(args: string[], slow: 'stdout' | 'stderr' = 'stdout') {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, COCKPIT_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  const out = { stdout: '', stderr: '' };
  let resuming: Promise<void> | undefined;
  for (const name of ['stdout', 'stderr'] as const) {
    const stream = child[name];
    let first = true;
    // Pause the slow stream after its first chunk so queued writes exceed the OS
    // pipe capacity. Keep a consumer attached: Node drains small child output on exit.
    stream.setEncoding('utf8').on('data', chunk => {
      out[name] += chunk;
      if (name === slow && first) {
        first = false;
        stream.pause();
        resuming = delay(50).then(() => { stream.resume(); });
      }
    });
  }
  const code = await done;
  await resuming;
  return { code, ...out };
}

/** Fixtures are typed against the server's response interfaces (excess keys rejected), so a
 *  renamed field fails `tsc` here instead of reaching users as `undefined` in CLI output. */
type Fixture<T> = Partial<T>;   // top-level fields optional; array items must be complete

const cases = [
  { sub: 'callers', args: ['target'], data: { callers: symbols.map(caller => ({ caller, callLines: [1, 2] })) } satisfies Fixture<CodeGraphCallersResponse>, text: symbols.map(s => `${s.filePath}:${s.startLine}\t${s.qualifiedName}\t[1,2]\n`).join('') },
  { sub: 'callees', args: ['target'], data: { callees: symbols.map(callee => ({ callee, callLines: [1, 2] })) } satisfies Fixture<CodeGraphCalleesResponse>, text: symbols.map(s => `${s.filePath}:${s.startLine}\t${s.qualifiedName}\t[1,2]\n`).join('') },
  { sub: 'impact', args: ['target'], data: { nodes: symbols.map(symbol => ({ depth: 1, symbol })) } satisfies Fixture<CodeGraphImpactResponse>, text: symbols.map(s => `d=1\t${s.filePath}:${s.startLine}\t${s.qualifiedName}\n`).join('') },
  { sub: 'file', args: ['core.ts'], data: { symbols: symbols.map(s => ({ ...s, qualifiedName: s.filePath, contentHash: '', children: [] })) } satisfies Fixture<FileDetailResponse>, text: symbols.map(s => `${s.kind}\t${s.startLine}-${s.endLine}\t${s.filePath}\n`).join('') },
  { sub: 'coedit', args: ['core.ts'], data: { totalCommits: 0, history: [], uncommitted: paths } satisfies Fixture<CoEditResponse>, text: paths.map(p => `-\t${p}\n`).join('') },
  { sub: 'related', args: ['target'], data: { results: symbols.map(s => ({ ...s, score: 0.4, relations: [{ type: 'caller' as const, callLines: [1] }] })) } satisfies Fixture<RelatedResponse>, text: symbols.map(s => `0.40\t${s.filePath}:${s.startLine}\t${s.qualifiedName}\t<caller>\n`).join('') },
  { sub: 'coedit', args: ['core.ts'], data: { totalCommits: 10, history: paths.map(filePath => ({ filePath, cooccurrence: 3, lastCoEdit: '', probability: 0.3 })), uncommitted: [] } satisfies Fixture<CoEditResponse>, text: paths.map(p => `3/10\t${p}\n`).join('') },
  { sub: 'affected', args: ['core.ts'], data: { testFiles: paths } satisfies Fixture<AffectedResponse>, text: paths.join('\n') + '\n' },
  { sub: 'affected', args: ['core.ts', '--as-cmd', 'vitest run'], data: { testFiles: paths }, text: `vitest run ${paths.map(p => JSON.stringify(p)).join(' ')}\n` },
];

describe('CLI output through slow OS pipes', () => {
  it('flushes the whole --explain-tests list on stderr before an empty search exits', async () => {
    const testFiles = paths.map(filePath => ({ filePath, rule: 'name *.test|spec|e2e.*' }));
    data = { files: [], symbols: [], filtered: { tests: testFiles.length, testFiles } };
    const result = await run(['search', 'target', '--explain-tests'], 'stderr');
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(64 * 1024);
    const lines = result.stderr.trimEnd().split('\n');
    expect(lines).toHaveLength(testFiles.length + 2);
    expect(lines[0]).toMatch(/^# tests left out: 8000 /);
    expect(lines.at(-2)).toBe(`# test\t${paths.at(-1)}\tname *.test|spec|e2e.*`);
    expect(lines.at(-1)).toBe('# 0 files · 0 symbols');
  });

  it.each(cases)('flushes all plain $sub output: $args', async (fixture) => {
    data = fixture.data;
    const result = await run([fixture.sub, ...fixture.args]);
    expect(result.code).toBe(0);
    // Only the one-line count summary (bin/cli/list.mjs contract) — and for a
    // runner command line, nothing.
    if (fixture.args.includes('--as-cmd')) expect(result.stderr).toBe('');
    else expect(result.stderr).toMatch(/^# (top )?8000 [^\n]*\n$/);
    expect(result.stdout.length).toBeGreaterThan(64 * 1024);
    expect(result.stdout).toBe(fixture.text);
  });
  it('flushes affected JSON and preserves its nonempty/empty exit codes', async () => {
    data = { testFiles: paths };
    const result = await run(['affected', 'core.ts', '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ ...(data as object), total: paths.length, offset: 0, truncated: false, next: null });
    data = { testFiles: [] };
    const empty = await run(['affected', 'core.ts', '--json']);
    expect(empty.code).toBe(1);
    expect(JSON.parse(empty.stdout)).toEqual({ ...(data as object), total: 0, offset: 0, truncated: false, next: null });
  });
});

describe('an unknown target is not an empty answer', () => {
  // The server answers an unknown name with target: null and empty relations; in
  // plain output that read exactly like "no callers" (exit 1), the absence a
  // review must never trust.
  it.each([
    ['callers', { qname: 'nope', target: null, callers: [] }],
    ['callees', { qname: 'nope', target: null, callees: [] }],
    ['impact', { qname: 'nope', target: null, nodes: [], truncated: false }],
    ['related', { target: null, results: [], coedit: [], degraded: false }],
  ])('%s exits 2 and says so, plain and --json', async (sub, body) => {
    data = body;
    const plain = await run([sub, 'nope']);
    expect(plain.code).toBe(2);
    expect(plain.stderr).toMatch(/^# not found: nope /);
    expect(plain.stdout).toBe('');
    const json = await run([sub, 'nope', '--json']);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.stdout).target).toBeNull();
  });

  it('on an incomplete index, says so first and does not claim the name is absent', async () => {
    data = { qname: 'nope', target: null, callers: [] };
    incomplete = true;
    try {
      const r = await run(['callers', 'nope']);
      expect(r.code).toBe(2);
      const lines = r.stderr.trim().split('\n');
      expect(lines[0]).toMatch(/^# incomplete: /);
      expect(lines[1]).toMatch(/^# not found: nope — not in the index, which is incomplete — it may still exist;/);
    } finally {
      incomplete = false;
    }
  });
});
