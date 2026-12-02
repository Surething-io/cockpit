import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    expect(md).toContain('from the declared layering');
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
    const body = await (await get({ path: 'pkg' })).json();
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
    const body = await (await get({ path: 'pkg' })).json();
    const entries = body.entries.map((e: { id: string; fn: string; writes: Array<{ writes: string[] }> }) =>
      [e.id, e.fn, e.writes.flatMap(w => w.writes)]).sort();
    expect(entries).toEqual([
      ['GET /api/mixed', 'pkg/a.ts#GET', []],
      // The entry is the route's own declaration; the factory it calls is on the path.
      ['POST /api/direct', 'src/app/api/direct/route.ts#POST', ['table keys']],
    ]);
  });

  it('rejects malformed layers', async () => {
    expect((await get({ path: 'src', layers: '{"order":"x"}' })).status).toBe(400);
    expect((await get({ path: 'src', layers: 'not json' })).status).toBe(400);
  });
});
