import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './maps';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
const get = (params: Record<string, string>) =>
  GET(new Request(`http://localhost/api/projectGraph/maps?${new URLSearchParams({ cwd, ...params })}`));

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-maps-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/a.ts', 'import { b } from "./b";\nexport function a() { return b(); }\n');
  await write('src/b.ts', 'import { a } from "./a";\nexport function b() { return db.insert(rows).values({}); }\nexport const c = () => a();\n');
});
afterEach(async () => {
  vi.restoreAllMocks();
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('maps API', () => {
  it('returns the maps as JSON, reading source for the write table', async () => {
    const res = await get({ path: 'src' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cycles).toEqual([['src/a.ts', 'src/b.ts']]);
    expect(body.states[0]).toMatchObject({ state: 'table rows', writers: [{ fn: 'src/b.ts#b', declLine: 2 }] });
  });

  it('renders markdown for a reviewer and honours declared layers', async () => {
    const layers = JSON.stringify({ order: ['outer', 'inner'], layers: { outer: ['src/a.ts'], inner: ['src/b.ts'] } });
    const res = await get({ path: 'src', layers, format: 'markdown' });
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const md = await res.text();
    expect(md).toContain('Imports between the declared layers:');
    expect(md).toContain('- inner → outer: src/b.ts → src/a.ts');
  });

  it('says in markdown how many test files were left out, and lists them on request', async () => {
    await write('src/a.test.ts', 'import { a } from "./a";\na();\n');
    const md = await (await get({ path: 'src', format: 'markdown', explainTests: 'true' })).text();
    expect(md).toContain('1 test file left out (excludeTests=false keeps them');
    expect(md).toContain('- src/a.test.ts ← name *.test|spec|e2e.*');
    const json = await (await get({ path: 'src' })).json();
    expect(json.filtered).toEqual({ tests: 1 });
    expect(await (await get({ path: 'src', format: 'markdown', excludeTests: 'false' })).text()).not.toContain('left out');
  });

  it('finds Next.js entries forwarded into the scope from route files outside it', async () => {
    await write('pkg/orders.ts', 'export function GET() { return 1; }\nexport function POST() { return db.insert(orders).values({}); }\n');
    // Outside `pkg`: one forwards everything, one forwards POST only.
    await write('src/app/api/orders/route.ts', "export * from '../../../../pkg/orders';\n");
    await write('src/app/api/orders/new/route.ts', "export { POST } from '../../../../../pkg/orders';\n");
    const body = await (await get({ path: 'pkg', reach: 'true' })).json();
    const entries = body.entries.map((e: { id: string; fn: string; writes: Array<{ writes: string[] }> }) =>
      [e.id, e.fn, e.writes.flatMap(w => w.writes)]).sort();
    expect(entries).toEqual([
      ['GET /api/orders', 'pkg/orders.ts#GET', []],
      ['POST /api/orders', 'pkg/orders.ts#POST', ['table orders']],
      ['POST /api/orders/new', 'pkg/orders.ts#POST', ['table orders']],
    ]);
  });

  it('binds forwards to their module and follows factory exports of outside routes (real index)', async () => {
    await write('pkg/a.ts', 'export function GET() { return 1; }\n');
    await write('pkg/b.ts', 'export function GET() { return db.insert(secret).values({}); }\nexport function helper() { return 1; }\n');
    await write('pkg/factory.ts', 'export function makeRoute(k: string) { return () => db.insert(keys).values({ k }); }\n');
    await write('src/app/api/mixed/route.ts', "import { helper } from '../../../../pkg/b';\nhelper();\nexport { GET } from '../../../../pkg/a';\n");
    await write('src/app/api/direct/route.ts', "import { makeRoute } from '../../../../pkg/factory';\nexport const POST = makeRoute('k');\n");
    const body = await (await get({ path: 'pkg', reach: 'true' })).json();
    const entries = body.entries.map((e: { id: string; fn: string; writes: Array<{ writes: string[] }> }) =>
      [e.id, e.fn, e.writes.flatMap(w => w.writes)]).sort();
    expect(entries).toEqual([
      ['GET /api/mixed', 'pkg/a.ts#GET', []],
      // The entry is the route's own declaration; the factory it calls is on the path.
      ['POST /api/direct', 'src/app/api/direct/route.ts#POST', ['table keys']],
    ]);
  });

  it('marks a hop matched by name only, in JSON and in markdown (real index)', async () => {
    await write('pkg/serve.ts', [
      'declare function make(): Store;',
      'export class Store { write(s: string) { return db.insert(rows).values({ s }); } }',
      // make().write: the receiver's type is unknown to the index — matched by name.
      'export function serve() { return make().write("x"); }',
    ].join('\n'));
    await write('src/app/api/h/route.ts', "import { serve } from '../../../../pkg/serve';\nexport async function GET() { return serve(); }\n");
    const body = await (await get({ path: 'pkg', reach: 'true' })).json();
    const entry = body.entries.find((e: { id: string }) => e.id === 'GET /api/h');
    expect(entry.writes).toEqual([{ sink: 'pkg/serve.ts#Store>write', writes: ['table rows'],
      via: ['src/app/api/h/route.ts#GET', 'pkg/serve.ts#serve', 'pkg/serve.ts#Store>write'], byNameHops: [1] }]);
    const md = await (await get({ path: 'pkg', format: 'markdown', reach: 'true' })).text();
    expect(md).toContain('- GET /api/h → GET → serve ~> Store>write  [table rows]');
    expect(md).toContain('`~>` = a call matched by name only');
  });

  /**
   * Public API = the names other modules import from a module (measured from
   * import statements, not declared): each with its definition site and its
   * distinct importing files. Same-module and test-file importers never count.
   */
  it('lists per module the names imported from outside, with definitions and importer counts (real index)', async () => {
    await write('a/impl.ts', 'export function f() { return 1; }\nexport function g() { return 2; }\nexport interface T { x: number }\n');
    await write('a/index.ts', "export { f } from './impl';\n");
    await write('a/user.ts', "import { f } from './impl';\nexport const own = f();\n");
    await write('b/one.ts', "import { f, type T } from '../a/impl';\nimport * as A from '../a/impl';\nexport const x: T = { x: f() + A.g() };\n");
    await write('c/two.ts', "import { f } from '../a';\nimport { f as f2 } from '../a/impl';\nexport const y = f() + f2();\n");
    await write('b/one.test.ts', "import { g } from '../a/impl';\ng();\n");
    await write('pkg/__init__.py', '');
    await write('pkg/svc.py', 'def run():\n    return 1\n\ndef _secret():\n    return 2\n');
    await write('app/main.py', 'from pkg.svc import run, _secret\nfrom pkg import svc\nrun(); _secret(); svc.run()\n');
    const body = await (await get({ path: '.' })).json();
    const api = Object.fromEntries(body.publicApi.map((m: { module: string; total: number; symbols: unknown[] }) => [m.module, [m.total, m.symbols]]));
    expect(api.a).toEqual([3, [
      { name: 'f', file: 'a/impl.ts', fn: 'a/impl.ts#f', declLine: 1, kind: 'function', importers: 2 },
      { name: '*', file: 'a/impl.ts', kind: 'module', importers: 1 },
      { name: 'f', file: 'a/index.ts', fn: 'a/impl.ts#f', declLine: 1, kind: 'function', importers: 1 },
    ]]);
    expect(api.pkg).toEqual([3, [
      { name: '*', file: 'pkg/svc.py', kind: 'module', importers: 1 },
      { name: '_secret', file: 'pkg/svc.py', fn: 'pkg/svc.py#_secret', declLine: 4, kind: 'function', importers: 1, private: true },
      { name: 'run', file: 'pkg/svc.py', fn: 'pkg/svc.py#run', declLine: 1, kind: 'function', importers: 1 },
    ]]);
    // Nothing outside imports from b, c or app.
    expect(Object.keys(api).sort()).toEqual(['a', 'pkg']);
    const md = await (await get({ path: '.', format: 'markdown' })).text();
    expect(md).toContain('## Public API');
    expect(md).toContain('a — 3 names imported from outside\n- f  function  a/impl.ts:1  ← 2');
    expect(md).toContain('- _secret  function  pkg/svc.py:4  ← 1  private');
  });

  it('decorator paths use only constants the parse tree declares at module level (real index)', async () => {
    await write('svc/r.py', [
      'ACCOUNT = "/accounts"',
      'DOC = """',
      'FAKE = "/fake"',
      '"""',
      '@router.get(ACCOUNT + "/list")',
      'def listing(): pass',
      '@router.get(FAKE)',
      'def faked(): pass',
    ].join('\n'));
    const body = await (await get({ path: 'svc' })).json();
    expect(body.entries.map((e: { id: string }) => e.id).sort()).toEqual(['GET /accounts/list', 'GET faked (path: FAKE)']);
  });

  it('public API: a re-export from another module counts as an import; a same-module barrel does not (real index)', async () => {
    await write('a/h.ts', 'export async function GET() { return 1; }\nexport function helper() { return 2; }\n');
    await write('a/x.ts', 'export function x1() { return 1; }\n');
    await write('a/index.ts', "export { helper } from './h';\n");
    await write('web/route.ts', "export { GET } from '../a/h';\n");
    await write('web/all.ts', "export * from '../a/x';\n");
    const body = await (await get({ path: '.' })).json();
    const api = body.publicApi.find((m: { module: string }) => m.module === 'a');
    expect(api.symbols.map((s: { name: string; file: string; importers: number }) => [s.name, s.file, s.importers])).toEqual([
      ['GET', 'a/h.ts', 1],
      ['*', 'a/x.ts', 1],
    ]);
  });

  it('public API: JSON lists every name imported from outside; markdown caps and points there', async () => {
    const names = Array.from({ length: 55 }, (_, i) => `f${i}`);
    await write('lib/many.ts', names.map(n => `export function ${n}() { return 1; }`).join('\n') + '\n');
    await write('app/use.ts', `import { ${names.join(', ')} } from '../lib/many';\nexport const all = [${names.join(', ')}];\n`);
    const body = await (await get({ path: '.' })).json();
    const lib = body.publicApi.find((m: { module: string }) => m.module === 'lib');
    expect(lib.total).toBe(55);
    expect(lib.symbols).toHaveLength(55);
    const md = await (await get({ path: '.', format: 'markdown' })).text();
    expect(md).toContain('- … 45 more (JSON `publicApi`)');
  });

  it('a folder with a package manifest is a module of its own (real files)', async () => {
    for (const pkg of ['packages/ui', 'packages/core', 'packages/py']) {
      await write(`${pkg}/${pkg.endsWith('py') ? 'pyproject.toml' : 'package.json'}`, pkg.endsWith('py') ? '[project]\n' : '{}\n');
    }
    await write('packages/ui/src/button.ts', "import { core } from '../../core/index';\nexport const button = () => core();\n");
    await write('packages/core/index.ts', 'export function core() { return 1; }\n');
    await write('packages/py/mod.py', 'def f():\n    return 1\n');
    await write('packages/loose.ts', 'export const loose = 1;\n');
    // Keep `packages` under the 40% split bar: only the manifests can make its packages modules.
    for (const n of ['c', 'd', 'e', 'f', 'g', 'h']) await write(`src/${n}.ts`, `export const ${n} = 1;\n`);
    const body = await (await get({ path: '.' })).json();
    const mods = Object.fromEntries(body.modules.map((m: { module: string; files: number }) => [m.module, m.files]));
    expect(mods['packages/ui']).toBe(1);
    expect(mods['packages/core']).toBe(1);
    expect(mods['packages/py']).toBe(1);
    expect(mods.packages).toBe(1);
    expect(body.layerMatrix['packages/ui']).toEqual({ 'packages/core': 1 });
  });

  it('comment ranges follow the content read, not its length: an equal-length edit after indexing (real index)', async () => {
    // The edit moves the comment from one write to the other without changing
    // the length. It lands after the index scan read the file, before maps reads it.
    const indexed = 'export function a() {\n  //db.insert(orders).values({});\n  db.insert(users).values({});;;\n}\n';
    const edited = 'export function a() {\n  db.insert(orders).values({});;;\n  //db.insert(users).values({});\n}\n';
    expect(edited.length).toBe(indexed.length);
    await write('pkg/a.ts', indexed);
    const target = path.join(cwd, 'pkg/a.ts');
    const read = fs.readFile.bind(fs);
    let reads = 0;
    vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]) === target && ++reads === 2) await fs.writeFile(target, edited);
      return read(...args);
    }) as typeof fs.readFile);
    const body = await (await get({ path: 'pkg' })).json();
    expect(reads).toBe(2); // the index scan, then the maps read
    expect(body.states.map((s: { state: string }) => s.state)).toEqual(['table orders']);
  });

  it('patterns read comment-free source: prose is no write, code after a regex or JSX text still is (real index)', async () => {
    await write('pkg/a.ts', [
      'export function a() {',
      '  // The UPDATE above already threw, so this is safe.',
      '  /* in-lock check + UPDATE WHERE guard */',
      '  return 1;',
      '}',
      'const url = /^https?:\\/\\//;',
      'export function b() { return db.insert(users).values({}); }',
    ].join('\n'));
    await write('pkg/v.tsx', 'export const V = () => <p>Use src/*.ts</p>;\nexport function c() { return db.insert(orders).values({}); }\n');
    await write('pkg/r.py', '# UPDATE ghosts SET x = 1\ndef d():\n    cur.execute("UPDATE accounts SET x = 1")\n');
    const body = await (await get({ path: 'pkg' })).json();
    expect(body.states.map((s: { state: string; writers: Array<{ fn: string }> }) => [s.state, s.writers.map(w => w.fn)]).sort()).toEqual([
      ['table accounts', ['pkg/r.py#d']],
      ['table orders', ['pkg/v.tsx#c']],
      ['table users', ['pkg/a.ts#b']],
    ]);
  });

  it('rejects malformed layers', async () => {
    expect((await get({ path: 'src', layers: '{"order":"x"}' })).status).toBe(400);
    expect((await get({ path: 'src', layers: 'not json' })).status).toBe(400);
  });
});
