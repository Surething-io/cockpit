import { describe, expect, it } from 'vitest';
import { buildArchitectureMaps, globToRegExp, renderArchitectureMaps } from './architectureMaps';
import type { EdgesFile } from '../projectGraph/edges';

const fn = (qualifiedName: string, startLine: number, endLine: number, declLine = startLine) =>
  ({ qualifiedName, kind: 'function', declLine, startLine, endLine });
const file = (path: string, over: Partial<EdgesFile>): EdgesFile =>
  ({ path, language: 'typescript', imports: [], importedFromOutside: [], functions: [], calls: [], ...over });

// A small TS service: routes → handler → service → repo, plus a util that reaches into the repo
// and a webhook dispatcher whose `case` and call sit on different lines.
const SOURCES: Record<string, string> = {
  'app/routes.ts': 'import { handleGet, handlePost } from "./handlers/h";\nrouter.get("/status", handleGet);\nrouter.post("/order", handlePost);\n',
  'app/handlers/h.ts': 'export function handleGet(req, res) { return status(); }\nexport function handlePost(req, res) { return place(); }\n',
  'app/services/s.ts': 'export function status() { return touch(); }\nexport function place() { return save(); }\n',
  'app/repo/r.ts': 'export function save() { return db.insert(orders).values({}); }\nexport function touch() { return tx.update(orders).set({}); }\nexport function forget(m) { m.delete(key); }\n',
  'app/utils/u.ts': 'export function fmt() { return 1; }\n',
  'app/handlers/hook.ts': 'switch (event.type) {\n  case "order.paid":\n    // grant credits\n    await handlePost(event);\n}\n',
};
const FILES: EdgesFile[] = [
  file('app/routes.ts', { imports: ['app/handlers/h.ts'] }),
  file('app/handlers/h.ts', {
    imports: ['app/services/s.ts'],
    functions: [fn('handleGet', 1, 1), fn('handlePost', 2, 2)],
    calls: [
      { from: 'handleGet', toFile: 'app/services/s.ts', to: 'status', lines: [1] },
      { from: 'handlePost', toFile: 'app/services/s.ts', to: 'place', lines: [2] },
    ],
  }),
  file('app/services/s.ts', {
    imports: ['app/repo/r.ts', 'app/handlers/h.ts'],
    functions: [fn('status', 1, 1), fn('place', 2, 2)],
    calls: [
      { from: 'status', toFile: 'app/repo/r.ts', to: 'touch', lines: [1] },
      { from: 'place', toFile: 'app/repo/r.ts', to: 'save', lines: [2] },
    ],
  }),
  file('app/repo/r.ts', { functions: [fn('save', 1, 1), fn('touch', 2, 2), fn('forget', 3, 3)], importedFromOutside: ['other/x.ts'] }),
  file('app/utils/u.ts', { imports: ['app/repo/r.ts'], functions: [fn('fmt', 1, 1)] }),
  file('app/handlers/hook.ts', { imports: ['app/handlers/h.ts'] }),
];
const LAYERS = {
  order: ['entry', 'service', 'persistence'],
  layers: { entry: ['app/routes.ts', 'app/handlers/**'], service: ['app/services/**'], persistence: ['app/repo/**'], util: ['app/utils/**'] },
  pure: ['util'],
};
const build = (layers = LAYERS as typeof LAYERS | undefined) =>
  buildArchitectureMaps({ directory: 'app', files: FILES, layers, readSource: (p) => SOURCES[p] ?? null });

describe('architecture maps', () => {
  it('matches globs across and within directories', () => {
    expect(globToRegExp('app/**').test('app/a/b.ts')).toBe(true);
    expect(globToRegExp('app/*.ts').test('app/a/b.ts')).toBe(false);
  });

  it('map 1: back edges against the declared order, impure layers, cycles, outside importers', () => {
    const m = build();
    expect(m.layersSource).toBe('declared');
    expect(m.backEdges).toEqual([{ from: 'app/services/s.ts', to: 'app/handlers/h.ts', fromLayer: 'service', toLayer: 'entry' }]);
    expect(m.impure).toEqual(['app/utils/u.ts imports app/repo/r.ts']);
    expect(m.cycles).toEqual([['app/handlers/h.ts', 'app/services/s.ts']]);
    expect(m.outsideImports).toEqual([{ from: 'other/x.ts', to: 'app/repo/r.ts', layer: 'persistence' }]);
    expect(m.fanIn[0]).toEqual(['app/handlers/h.ts', 3]);
  });

  it('map 2: entries from registrations and multi-line event dispatch reach writes through the call graph', () => {
    const m = build();
    const byId = Object.fromEntries(m.entries.map((e) => [e.id, e]));
    expect(Object.keys(byId).sort()).toEqual(['GET /status', 'POST /order', 'event order.paid']);
    expect(byId['POST /order'].writes.map((w) => [w.writes, w.via.map((k) => k.split('#')[1])])).toEqual([
      [['table orders'], ['handlePost', 'place', 'save']],
    ]);
    // A GET that ends in a write is surfaced; Map.delete is not mistaken for a table write.
    expect(byId['GET /status'].writes[0].writes).toEqual(['table orders']);
    expect(m.states.find((s) => s.state === 'table orders')!.writers.map((w) => w.fn)).toEqual(['app/repo/r.ts#save', 'app/repo/r.ts#touch']);
    const md = renderArchitectureMaps(m);
    expect(md).toContain('Read-only verbs that reach a write:');
    expect(md).toContain('- GET /status → handleGet → status → touch  [table orders]');
    expect(md).toContain('{app/handlers/h.ts, app/services/s.ts} — 2 files reaching each other');
  });

  it('recognises Python decorators and program main', () => {
    const py: EdgesFile[] = [file('pkg/api.py', { language: 'python', functions: [fn('get_quotes', 1, 3, 2), fn('main', 5, 6)] })];
    const src = '@app.get("/api/quotes")\ndef get_quotes():\n    return 1\n\ndef main():\n    pass\nif __name__ == "__main__":\n    main()\n';
    const m = buildArchitectureMaps({ directory: 'pkg', files: py, readSource: () => src });
    expect(m.layersSource).toBe('guessed');
    expect(m.entries.map((e) => e.id).sort()).toEqual(['GET /api/quotes', 'program pkg/api.py']);
  });

  describe('route entries and whole-index reachability (contract C4)', () => {
    const files: EdgesFile[] = [
      file('pkg/orders.ts', {
        functions: [fn('GET', 1, 1), fn('save', 2, 2)],
        calls: [{ from: 'GET', toFile: 'pkg/orders.ts', to: 'save', lines: [1] }],
      }),
    ];
    const SRC: Record<string, string> = { 'pkg/orders.ts': 'export function GET() { return save(); }\nexport function save() { return db.insert(orders).values({}); }\n' };
    // The call graph outside the scope, as the whole index would give it.
    const OUTSIDE: Record<string, string[]> = {
      'src/app/api/new/route.ts#{\n  GET,\n}': ['lib/facade.ts#run'],
      'lib/facade.ts#run': ['pkg/orders.ts#save'],
      'lib/x.ts#GET': ['lib/x.ts#y'],
    };
    const build = (routes: Parameters<typeof buildArchitectureMaps>[0]['routes']) =>
      buildArchitectureMaps({ directory: 'pkg', files, routes, outsideCalls: (k) => (OUTSIDE[k] ?? []).map((to) => ({ to })), readSource: (p) => SRC[p] ?? null });

    it('joins an entry defined in the scope to the call graph', () => {
      const m = build([{ method: 'GET', url: '/api/orders', fn: 'pkg/orders.ts#GET' }]);
      expect(m.entries.map((e) => [e.id, e.fn, e.writes.map((w) => w.via)])).toEqual([
        ['GET /api/orders', 'pkg/orders.ts#GET', [['pkg/orders.ts#GET', 'pkg/orders.ts#save']]],
      ]);
    });

    it('follows an entry outside the scope through outside layers into it', () => {
      const fnKey = 'src/app/api/new/route.ts#{\n  GET,\n}';
      const m = build([{ method: 'GET', url: '/api/new', fn: fnKey }]);
      expect(m.entries).toEqual([{ id: 'GET /api/new', fn: fnKey, writes: [
        { sink: 'pkg/orders.ts#save', writes: ['table orders'], via: [fnKey, 'lib/facade.ts#run', 'pkg/orders.ts#save'] },
      ] }]);
      // A destructuring declaration's multi-line name renders on one line.
      expect(renderArchitectureMaps(m)).toContain('- GET /api/new → { GET, } → run → save  [table orders]');
    });

    it('leaves out entries that never reach the scope', () => {
      expect(build([{ method: 'GET', url: '/elsewhere', fn: 'lib/x.ts#GET' }]).entries).toEqual([]);
    });
  });

  it('guesses layers below the scope, not from a repo prefix such as apps/api/', () => {
    const m = buildArchitectureMaps({
      directory: 'apps/api/src/billing',
      files: [file('apps/api/src/billing/services/a.ts', {}), file('apps/api/src/billing/handlers/b.ts', {})],
      readSource: () => '',
    });
    expect(m.layerOf).toEqual({ 'apps/api/src/billing/services/a.ts': 'service', 'apps/api/src/billing/handlers/b.ts': 'entry' });
  });

  /**
   * A reach claim ("entry E reaches write W") is a guess only when no exact
   * path exists — a shorter by-name path must not hide a longer exact one —
   * and every output derived from reach carries that: the path in `entries`,
   * `states[].entriesByName`, and in markdown the multi-entry list, the
   * read-only verbs and map 3.
   */
  describe('a reach is by name only when no exact path exists, in every output', () => {
    const SRC = 'export function w1() { return db.insert(t1).values({}); }\nexport function w2() { return db.insert(t2).values({}); }\n'
      + 'export function mid() { return w1(); }\nexport function ea() {}\nexport function eb() {}\nexport function ec() {}\n';
    const call = (from: string, to: string, byName?: true) => ({ from, toFile: 'a.ts', to, lines: [1], ...(byName ? { byName } : {}) });
    const m = buildArchitectureMaps({
      directory: '.',
      readSource: () => SRC,
      files: [file('a.ts', {
        functions: [fn('w1', 1, 1), fn('w2', 2, 2), fn('mid', 3, 3), fn('ea', 4, 4), fn('eb', 5, 5), fn('ec', 6, 6)],
        calls: [
          call('ea', 'w1', true), call('ea', 'mid'), call('mid', 'w1'),   // GET /a: a short guess and a longer exact path
          call('eb', 'w1', true),                                          // GET /b: by name only
          call('ec', 'w2'), call('ec', 'w1', true),                        // POST /c: w2 exact, w1 by name only
        ],
      })],
      routes: [
        { method: 'GET', url: '/a', fn: 'a.ts#ea' },
        { method: 'GET', url: '/b', fn: 'a.ts#eb' },
        { method: 'POST', url: '/c', fn: 'a.ts#ec' },
      ],
    });

    it('JSON: the exact path wins; only by-name reaches carry byNameHops and entriesByName', () => {
      const writes = Object.fromEntries(m.entries.map((e) => [e.id, e.writes.filter((h) => h.sink !== e.fn)]));
      expect(writes['GET /a']).toEqual([
        { sink: 'a.ts#w1', writes: ['table t1'], via: ['a.ts#ea', 'a.ts#mid', 'a.ts#w1'] },
      ]);
      expect(writes['GET /b']).toEqual([{ sink: 'a.ts#w1', writes: ['table t1'], via: ['a.ts#eb', 'a.ts#w1'], byNameHops: [0] }]);
      expect(writes['POST /c'].map((h) => [h.sink, h.byNameHops])).toEqual([['a.ts#w2', undefined], ['a.ts#w1', [0]]]);
      expect(m.states.find((s) => s.state === 'table t1')).toMatchObject({
        entries: ['GET /a', 'GET /b', 'POST /c'], entriesByName: ['GET /b', 'POST /c'],
      });
      expect(m.states.find((s) => s.state === 'table t2')).not.toHaveProperty('entriesByName');
    });

    it('markdown: the multi-entry list, the read-only verbs and map 3 say which reaches are by name', () => {
      const md = renderArchitectureMaps(m);
      expect(md).toContain('a.ts#w1  [table t1]  ← 3 entries (2 by name only)\n    GET /a · GET /b ~ · POST /c ~');
      expect(md).toContain('- GET /a → ea → mid → w1  [table t1]');
      expect(md).toContain('- GET /b → eb ~> w1  [table t1]');
      expect(md).toContain('table t1  ← 1 writer fns, 3 entry points (2 by name only)');
      expect(md).toContain('`~` after an entry: it reaches that write only through such a call');
    });
  });
});
