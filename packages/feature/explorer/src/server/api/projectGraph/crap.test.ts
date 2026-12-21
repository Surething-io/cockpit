import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './crap';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
/** Move a file's mtime `seconds` into the future. */
async function touch(file: string, seconds: number): Promise<void> {
  const t = new Date(Date.now() + seconds * 1000);
  await fs.utimes(path.join(cwd, file), t, t);
}
const get = (params: Record<string, string> | URLSearchParams) => {
  const q = new URLSearchParams(params);
  q.set('cwd', cwd);
  return GET(new Request(`http://localhost/api/projectGraph/crap?${q}`));
};

const SRC = [
  'export function risky(a: number, b: number) {', // 1
  '  if (a > 1) { return 1; }',                    // 2
  '  if (b > 1) { return 2; }',                    // 3
  '  return a && b ? 3 : 4;',                      // 4  (CC = 1 + 2 if + && + ?: = 5)
  '}',                                             // 5
  'export function safe() {',                      // 6
  '  return 1;',                                   // 7
  '}',                                             // 8
].join('\n');
const LCOV = ['SF:src/m.ts', 'DA:2,1', 'DA:3,0', 'DA:4,0', 'DA:7,4', 'end_of_record'].join('\n');

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-crap-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/m.ts', `${SRC}\n`);
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('crap API', () => {
  it('without a report: complexity only, worst first', async () => {
    const json = await (await get({ path: 'src' })).json();
    expect(json).toMatchObject({ reports: [], unmatched: 0, ambiguous: [], measured: 0, total: 2, staleFiles: [] });
    expect(json.functions.map((f: { qualifiedName: string; complexity: number; crap: null }) => [f.qualifiedName, f.complexity, f.crap]))
      .toEqual([['risky', 5, null], ['safe', 1, null]]);
    expect(json.filtered).toEqual({ tests: 0 });
  });

  it('pages worst first: offset picks up where limit stopped', async () => {
    const first = await (await get({ path: 'src', limit: '1' })).json();
    const rest = await (await get({ path: 'src', limit: '1', offset: '1' })).json();
    expect(first).toMatchObject({ total: 2, offset: 0, truncated: true });
    expect(rest).toMatchObject({ total: 2, offset: 1, truncated: false });
    expect([...first.functions, ...rest.functions].map((f: { qualifiedName: string }) => f.qualifiedName)).toEqual(['risky', 'safe']);
  });

  it('finds coverage/lcov.info and scores CRAP from it', async () => {
    await write('coverage/lcov.info', LCOV);
    await touch('coverage/lcov.info', 60);
    const json = await (await get({ path: 'src' })).json();
    expect(json.reports).toMatchObject([{ path: 'coverage/lcov.info', files: 1 }]);
    expect(json.staleFiles).toEqual([]);
    expect(json.functions[0]).toMatchObject({ qualifiedName: 'risky', complexity: 5, coverage: 33.3, basis: 'lines', crap: 12.4 });
    expect(json.functions[1]).toMatchObject({ qualifiedName: 'safe', coverage: 100, crap: 1 });
  });

  it('reads a named report, flags sources newer than it, and rejects a missing one', async () => {
    await write('src/other.ts', 'export function other(a: number) {\n  return a > 1 ? a : 0;\n}\n');
    await write('scratch/before.info', LCOV);
    await touch('src/m.ts', 60); // edited after the report was written
    await touch('src/other.ts', 60); // also newer, but the report never covered it
    const json = await (await get({ path: 'src', coverage: 'scratch/before.info' })).json();
    expect(json.reports[0].path).toBe('scratch/before.info');
    expect(json.measured).toBe(2); // other() has no record
    expect(json.staleFiles).toEqual(['src/m.ts']);
    expect((await get({ coverage: 'nope.info' })).status).toBe(400);
  });
});

// A real coverage.py 7.18 run (`coverage run --branch -m unittest`, `coverage lcov`)
// over this module, with a test calling only Cart(...) and checkout(...).
const PY_SOURCE = "import functools\n\n\ndef logged(fn):\n    @functools.wraps(fn)\n    def wrapper(*args, **kwargs):\n        return fn(*args, **kwargs)\n    return wrapper\n\n\nclass Cart:\n    def __init__(self, items):\n        self.items = list(items)\n\n    def total(self, member):\n        t = sum(i[\"price\"] for i in self.items if i[\"qty\"] > 0)\n        if member and t > 100:\n            t *= 0.9\n        return t\n\n\nclass Refund:\n    def __init__(self, reason):\n        self.reason = reason\n\n    def amount(self, qty):\n        if self.reason == \"damaged\":\n            return qty * 10\n        if self.reason in (\"late\", \"wrong\"):\n            return qty * 5\n        return 0\n\n\n@logged\ndef checkout(cart, member=False):\n    total = cart.total(member)\n    if total > 1000:\n        raise ValueError(\"too big\")\n    return total\n\n\n@logged\ndef unused_route(x):\n    if x:\n        return 1\n    return 2\n\n\ndef one_liner(): return 42\n";
const PY_LCOV = "SF:pkg/shop.py\nDA:1,1\nDA:4,1\nDA:5,1\nDA:6,1\nDA:7,1\nDA:8,1\nDA:11,1\nDA:12,1\nDA:13,1\nDA:15,1\nDA:16,1\nDA:17,1\nDA:18,1\nDA:19,1\nDA:22,1\nDA:23,1\nDA:24,0\nDA:26,1\nDA:27,0\nDA:28,0\nDA:29,0\nDA:30,0\nDA:31,0\nDA:34,1\nDA:35,1\nDA:36,1\nDA:37,1\nDA:38,0\nDA:39,1\nDA:42,1\nDA:43,1\nDA:44,0\nDA:45,0\nDA:46,0\nDA:49,1\nLF:35\nLH:25\nFN:6,8,logged\nFNDA:1,logged\nFN:7,7,logged.wrapper\nFNDA:1,logged.wrapper\nFN:13,13,Cart.__init__\nFNDA:1,Cart.__init__\nFN:16,19,Cart.total\nFNDA:1,Cart.total\nFN:24,24,Refund.__init__\nFNDA:0,Refund.__init__\nFN:27,31,Refund.amount\nFNDA:0,Refund.amount\nFN:36,39,checkout\nFNDA:1,checkout\nFN:44,46,unused_route\nFNDA:0,unused_route\nFN:49,49,one_liner\nFNDA:1,one_liner\nFNF:9\nFNH:6\nBRDA:17,0,jump to line 18,1\nBRDA:17,0,jump to line 19,0\nBRDA:27,0,jump to line 28,-\nBRDA:27,0,jump to line 29,-\nBRDA:29,0,jump to line 30,-\nBRDA:29,0,jump to line 31,-\nBRDA:37,0,jump to line 38,0\nBRDA:37,0,jump to line 39,1\nBRDA:44,0,jump to line 45,-\nBRDA:44,0,jump to line 46,-\nBRDA:49,0,return from function 'one_liner',0\nBRDA:49,0,exit the module,1\nBRF:12\nBRH:3\nend_of_record\n";

describe('crap API: staleness asks the file system', () => {
  it('a file changed and changed back after the index cached it is stale against a report made in between', async () => {
    await get({ path: 'src' });                                   // the index caches A
    await write('src/m.ts', `// B\n${SRC}\n`);                   // B: lines move down …
    await write('cov/lcov.info', LCOV.replace('DA:2,1', 'DA:3,1')); // … and the report is made on B
    await touch('cov/lcov.info', 60);
    await write('src/m.ts', `${SRC}\n`);                          // back to A: same content as cached
    await touch('src/m.ts', 120);
    const json = await (await get({ path: 'src', coverage: 'cov/lcov.info' })).json();
    expect(json.staleFiles).toEqual(['src/m.ts']);
  });
});

describe('crap API: a body that starts on the declaration line', () => {
  it('parses the file again and counts that line\'s branches', async () => {
    await write('src/pred.ts', 'export const isX = (a: { kind: string; ok: boolean }) => a.kind === "x" &&\n  a.ok;\n');
    // V8: entry block and the `&&` left side taken on line 1, the right side never.
    await write('cov/lcov.info', ['SF:src/pred.ts', 'FN:1,isX', 'FNDA:2,isX', 'BRDA:1,0,0,2', 'BRDA:1,1,0,2', 'BRDA:1,1,1,0', 'DA:1,1', 'DA:2,1', 'end_of_record'].join('\n'));
    await touch('cov/lcov.info', 60);
    const json = await (await get({ path: 'src', coverage: 'cov/lcov.info' })).json();
    const isX = json.functions.find((f: { qualifiedName: string }) => f.qualifiedName === 'isX');
    expect(isX).toMatchObject({ basis: 'branches', coverage: 66.7 }); // was 100% from line 2 alone
    expect(json.staleFiles).toEqual([]);

    // Saved again with the same content: a new mtime, the same ranges — still measured.
    await write('src/pred.ts', 'export const isX = (a: { kind: string; ok: boolean }) => a.kind === "x" &&\n  a.ok;\n');
    await touch('src/pred.ts', 30);
    const again = await (await get({ path: 'src', coverage: 'cov/lcov.info' })).json();
    expect(again.functions.find((f: { qualifiedName: string }) => f.qualifiedName === 'isX')).toMatchObject({ coverage: 66.7 });
    expect(again.staleFiles).toEqual([]);
  });
});

describe('crap API on a real coverage.py report', () => {
  it('functions never called score 0 by their records; decorators and def lines do not count', async () => {
    await write('pkg/__init__.py', '');
    await write('pkg/shop.py', PY_SOURCE);
    await write('cov/lcov.info', PY_LCOV);
    await touch('cov/lcov.info', 60);
    const json = await (await get({ path: 'pkg', coverage: 'cov/lcov.info' })).json();
    expect(json).toMatchObject({ unmatched: 0, external: 0, ambiguous: [], staleFiles: [] });
    const by = Object.fromEntries(json.functions.map((f: { qualifiedName: string; basis: string; coverage: number }) => [f.qualifiedName, [f.basis, f.coverage]]));
    expect(by).toMatchObject({
      'Refund>__init__': ['calls', 0],   // def line ran at import; FN 24..24, FNDA 0
      'Refund>amount': ['calls', 0],
      unused_route: ['calls', 0],        // @logged ran at import
      checkout: ['branches', 50],
      'Cart>total': ['branches', 50],
      'Cart>__init__': ['lines', 100],
      one_liner: ['branches', 50],       // known limit: never called, but its one line is its definition
    });
  });
});
