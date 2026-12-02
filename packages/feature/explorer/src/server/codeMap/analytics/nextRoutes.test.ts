/**
 * Contract for Next.js App Router entries: every way Next.js lets a route file
 * export a handler, built from the forms the framework allows rather than from
 * the ones a given repo happens to use. Real index, no source-text reading.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCodeIndex, invalidateIndex } from '../projectGraph/codeIndex';
import { callTargets } from '../projectGraph/edges';
import { nextRouteEntries, nextRouteUrl } from './nextRoutes';

let cwd: string;
async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), content);
}
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-next-routes-'));
  execFileSync('git', ['init', '-q'], { cwd });
});
afterEach(async () => { invalidateIndex(cwd); await fs.rm(cwd, { recursive: true, force: true }); });

/** `METHOD url → definition` for every entry, plus the resolved calls of one. */
async function entries() {
  const index = await getCodeIndex(cwd);
  const all = nextRouteEntries(index);
  return {
    ids: all.map((e) => `${e.method} ${e.url} → ${e.fn}`),
    callsOf: (method: string, url: string) => {
      const e = all.find((x) => x.method === method && x.url === url);
      return e ? callTargets(index, e.fn).map((c) => c.to) : [];
    },
  };
}

describe('nextRouteUrl', () => {
  it('maps app-router files to URLs and nothing else', () => {
    expect(nextRouteUrl('src/app/api/projectGraph/maps/route.ts')).toBe('/api/projectGraph/maps');
    expect(nextRouteUrl('app/(admin)/@modal/users/[id]/route.js')).toBe('/users/[id]');
    expect(nextRouteUrl('src/app/route.ts')).toBe('/');
    expect(nextRouteUrl('apps/web/src/app/api/x/route.tsx')).toBe('/api/x');
    expect(nextRouteUrl('src/app/api/x/page.tsx')).toBeNull();
    expect(nextRouteUrl('src/lib/route.ts')).toBeNull();
  });
});

describe('Next.js route entries', () => {
  it('handlers defined in the route file: function, wrapped arrow, unexported locals ignored', async () => {
    await write('src/app/api/a/route.ts', [
      'export async function GET() { return list(); }',
      'export const POST = handler((req) => save(req));',
      'const DELETE = () => 1;',
      'function list() { return 1; }',
      'function save(r: unknown) { return r; }',
    ].join('\n'));
    expect((await entries()).ids).toEqual([
      'GET /api/a → src/app/api/a/route.ts#GET',
      'POST /api/a → src/app/api/a/route.ts#POST',
    ]);
  });

  it('forwards: export *, named, renamed, through a two-level barrel', async () => {
    await write('lib/orders/handlers.ts', 'export function GET() { return 1; }\nexport function POST() { return 2; }\nexport function save() { return 3; }\n');
    await write('lib/orders/index.ts', "export * from './handlers';\n");
    await write('src/app/api/all/route.ts', "export * from '../../../../lib/orders/handlers';\n");
    await write('src/app/api/named/route.ts', "export { POST, save as PUT } from '../../../../lib/orders/handlers';\n");
    await write('src/app/api/barrel/route.ts', "export * from '../../../../lib/orders';\n");
    expect((await entries()).ids).toEqual([
      'GET /api/all → lib/orders/handlers.ts#GET',
      'POST /api/all → lib/orders/handlers.ts#POST',
      'GET /api/barrel → lib/orders/handlers.ts#GET',
      'POST /api/barrel → lib/orders/handlers.ts#POST',
      'POST /api/named → lib/orders/handlers.ts#POST',
      'PUT /api/named → lib/orders/handlers.ts#save',
    ]);
  });

  it('a plain import is never a handler, even when that module exports one', async () => {
    await write('lib/a.ts', 'export function GET() { return 1; }\n');
    await write('lib/b.ts', 'export function GET() { return 2; }\nexport function helper() { return 3; }\n');
    await write('src/app/api/mixed/route.ts', "import { helper } from '../../../../lib/b';\nhelper();\nexport { GET } from '../../../../lib/a';\n");
    expect((await entries()).ids).toEqual(['GET /api/mixed → lib/a.ts#GET']);
  });

  it('factories: single-line, multi-line, aliased import, destructuring across lines', async () => {
    await write('lib/factory.ts', [
      'export function makeRoute(k: string) { return () => k; }',
      'export function makeRoutes(k: string) { return { GET: () => k, PUT: () => k }; }',
    ].join('\n'));
    await write('src/app/api/one/route.ts', "import { makeRoute } from '../../../../lib/factory';\nexport const GET = makeRoute('one');\n");
    await write('src/app/api/multi/route.ts', "import { makeRoute } from '../../../../lib/factory';\nexport const POST =\n  makeRoute(\n    'multi',\n  );\n");
    await write('src/app/api/alias/route.ts', "import { makeRoute as make } from '../../../../lib/factory';\nexport const DELETE = make('alias');\n");
    await write('src/app/api/pair/route.ts', "import { makeRoutes } from '../../../../lib/factory';\nexport const {\n  GET,\n  PUT,\n} = makeRoutes('pair');\n");
    const { ids, callsOf } = await entries();
    expect(ids).toEqual([
      'DELETE /api/alias → src/app/api/alias/route.ts#DELETE',
      'POST /api/multi → src/app/api/multi/route.ts#POST',
      'GET /api/one → src/app/api/one/route.ts#GET',
      // A destructuring declaration's name is its pattern text, verbatim.
      'GET /api/pair → src/app/api/pair/route.ts#{\n  GET,\n  PUT,\n}',
      'PUT /api/pair → src/app/api/pair/route.ts#{\n  GET,\n  PUT,\n}',
    ].sort((a, b) => a.split(' ')[1].localeCompare(b.split(' ')[1]) || a.localeCompare(b)));
    // The definition's calls are the index's resolved targets — aliases included.
    expect(callsOf('GET', '/api/one')).toEqual(['lib/factory.ts#makeRoute']);
    expect(callsOf('POST', '/api/multi')).toEqual(['lib/factory.ts#makeRoute']);
    expect(callsOf('DELETE', '/api/alias')).toEqual(['lib/factory.ts#makeRoute']);
    expect(callsOf('PUT', '/api/pair')).toEqual(['lib/factory.ts#makeRoutes']);
  });

  it('one statement declaring several methods: each method enters at its own factory', async () => {
    await write('lib/factory.ts', 'export function makeGet() { return 1; }\nexport function makePost() { return 2; }\n');
    await write('src/app/api/both/route.ts', "import { makeGet, makePost } from '../../../../lib/factory';\nexport const GET = makeGet(),\n  POST = makePost();\n");
    const { ids, callsOf } = await entries();
    expect(ids).toEqual(['GET /api/both → src/app/api/both/route.ts#GET', 'POST /api/both → src/app/api/both/route.ts#POST']);
    expect(callsOf('GET', '/api/both')).toEqual(['lib/factory.ts#makeGet']);
    expect(callsOf('POST', '/api/both')).toEqual(['lib/factory.ts#makePost']);
  });

  it('skips ambiguous wildcards, survives export cycles, and ignores types named like methods', async () => {
    await write('lib/x.ts', 'export function GET() { return 1; }\n');
    await write('lib/y.ts', 'export function GET() { return 2; }\n');
    await write('src/app/api/ambiguous/route.ts', "export * from '../../../../lib/x';\nexport * from '../../../../lib/y';\n");
    await write('lib/c1.ts', "export * from './c2';\nexport function POST() { return 1; }\n");
    await write('lib/c2.ts', "export * from './c1';\n");
    await write('src/app/api/cycle/route.ts', "export * from '../../../../lib/c2';\n");
    await write('src/app/api/typed/route.ts', 'export type GET = string;\nexport interface POST { a: 1 }\n');
    expect((await entries()).ids).toEqual(['POST /api/cycle → lib/c1.ts#POST']);
  });
});
