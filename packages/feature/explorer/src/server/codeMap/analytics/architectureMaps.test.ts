import { describe, expect, it } from 'vitest';
import { buildArchitectureMaps, globToRegExp, renderArchitectureMaps } from './architectureMaps';
import { assignModules } from './modules';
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
const build = (layers: typeof LAYERS | null = LAYERS, reach = false) =>
  buildArchitectureMaps({ directory: 'app', files: FILES, layers: layers ?? undefined, readSource: (p) => SOURCES[p] ?? null, reach });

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

  it('map 2: entries from registrations and multi-line event dispatch, with their handler and direct calls', () => {
    const m = build();
    expect(m.reach).toBe(false);
    expect(m.entries.map((e) => [e.id, e.fn, e.declLine, e.calls]).sort()).toEqual([
      ['GET /status', 'app/handlers/h.ts#handleGet', 1, [{ fn: 'app/services/s.ts#status', declLine: 1 }]],
      ['POST /order', 'app/handlers/h.ts#handlePost', 2, [{ fn: 'app/services/s.ts#place', declLine: 2 }]],
      ['event order.paid', 'app/handlers/h.ts#handlePost', 2, [{ fn: 'app/services/s.ts#place', declLine: 2 }]],
    ]);
    // Map.delete is not mistaken for a table write.
    expect(m.states).toEqual([{ state: 'table orders', writers: [{ fn: 'app/repo/r.ts#save', declLine: 1 }, { fn: 'app/repo/r.ts#touch', declLine: 2 }] }]);
    const md = renderArchitectureMaps(m);
    expect(md).toContain('- GET /status  app/handlers/h.ts:1 handleGet → status (app/services/s.ts:1)');
    expect(md).toContain('table orders  ← 2 writer fns\n    app/repo/r.ts:save:1\n    app/repo/r.ts:touch:2');
    expect(md).toContain('{app/handlers/h.ts, app/services/s.ts} — 2 files reaching each other');
  });

  /**
   * Maps states only what syntax settles. A multi-hop path needs a complete call
   * graph, so it is opt-in (`reach`), and no output ever claims that an entry
   * reaches nothing — an incomplete graph cannot prove a negative.
   */
  it('multi-hop entry → write paths only with reach; never a "reaches no write" claim', () => {
    const plain = build();
    expect(plain.entries.every((e) => e.writes === undefined)).toBe(true);
    expect(plain.states.every((s) => s.entries === undefined)).toBe(true);
    const plainMd = renderArchitectureMaps(plain);
    expect(plainMd).not.toContain('Entry → write paths');
    expect(plainMd).not.toMatch(/reaching no write/i);

    const reached = build(LAYERS, true);
    expect(reached.reach).toBe(true);
    const byId = Object.fromEntries(reached.entries.map((e) => [e.id, e]));
    expect(byId['POST /order'].writes!.map((w) => [w.writes, w.via.map((k) => k.split('#')[1])])).toEqual([
      [['table orders'], ['handlePost', 'place', 'save']],
    ]);
    expect(reached.states[0].entries).toEqual(['GET /status', 'POST /order', 'event order.paid']);
    const md = renderArchitectureMaps(reached);
    expect(md).toContain('## Entry → write paths (reach=true)');
    expect(md).toContain('- GET /status → handleGet → status → touch  [table orders]');
    expect(md).toContain('table orders  ← 2 writer fns, 3 entry points');
    expect(md).not.toMatch(/reaching no write/i);
  });

  it('direct calls are exact edges only, and skip left-out files', () => {
    const m = buildArchitectureMaps({
      directory: 'a', readSource: () => '@app.get("/x")\ndef h():\n    pass\n',
      files: [file('a/h.py', {
        language: 'python', functions: [fn('h', 1, 3, 2), fn('g', 4, 4), fn('t', 5, 5)],
        calls: [{ from: 'h', toFile: 'a/h.py', to: 'g', lines: [3] }, { from: 'h', toFile: 'a/h.py', to: 't', lines: [3], byName: true },
          { from: 'h', toFile: 'a/x.test.py', to: 'k', lines: [3] }],
      })],
      excluded: (p) => p.includes('.test.'),
    });
    expect(m.entries).toEqual([{ id: 'GET /x', fn: 'a/h.py#h', declLine: 2, calls: [{ fn: 'a/h.py#g', declLine: 4 }] }]);
  });

  it('recognises Python decorators and program main', () => {
    const py: EdgesFile[] = [file('pkg/api.py', { language: 'python', functions: [fn('get_quotes', 1, 3, 2), fn('main', 5, 6)] })];
    const src = '@app.get("/api/quotes")\ndef get_quotes():\n    return 1\n\ndef main():\n    pass\nif __name__ == "__main__":\n    main()\n';
    const m = buildArchitectureMaps({ directory: 'pkg', files: py, readSource: () => src });
    expect(m.layersSource).toBe('folders');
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
      buildArchitectureMaps({ directory: 'pkg', files, routes, outsideCalls: (k) => (OUTSIDE[k] ?? []).map((to) => ({ to })), readSource: (p) => SRC[p] ?? null, reach: true });

    it('joins an entry defined in the scope to the call graph', () => {
      const m = build([{ method: 'GET', url: '/api/orders', fn: 'pkg/orders.ts#GET' }]);
      expect(m.entries.map((e) => [e.id, e.fn, e.writes!.map((w) => w.via)])).toEqual([
        ['GET /api/orders', 'pkg/orders.ts#GET', [['pkg/orders.ts#GET', 'pkg/orders.ts#save']]],
      ]);
    });

    it('follows an entry outside the scope through outside layers into it', () => {
      const fnKey = 'src/app/api/new/route.ts#{\n  GET,\n}';
      const m = build([{ method: 'GET', url: '/api/new', fn: fnKey }]);
      expect(m.entries).toEqual([{ id: 'GET /api/new', fn: fnKey, calls: [{ fn: 'lib/facade.ts#run' }], writes: [
        { sink: 'pkg/orders.ts#save', writes: ['table orders'], via: [fnKey, 'lib/facade.ts#run', 'pkg/orders.ts#save'] },
      ] }]);
      // A destructuring declaration's multi-line name renders on one line.
      expect(renderArchitectureMaps(m)).toContain('- GET /api/new → { GET, } → run → save  [table orders]');
    });

    it('leaves out entries that never reach the scope', () => {
      expect(build([{ method: 'GET', url: '/elsewhere', fn: 'lib/x.ts#GET' }]).entries).toEqual([]);
    });
  });

  /**
   * Without a declared layering nothing is guessed from directory names: the
   * units are the modules (folders), unordered, so no back edge or pure layer
   * is claimed however layer-like the names look.
   */
  it('without layers: units are modules, no order, no back edges or pure layers', () => {
    const m = build(null);
    expect(m.layersSource).toBe('folders');
    expect(m.modules.map((x) => [x.module, x.files, x.entries, x.writers])).toEqual([
      ['app/handlers', 2, 3, 0],
      ['app', 1, 0, 0],
      ['app/repo', 1, 0, 2],
      ['app/services', 1, 0, 0],
      ['app/utils', 1, 0, 0],
    ]);
    expect(m.layerOf['app/handlers/h.ts']).toBe('app/handlers');
    expect(m.layerMatrix['app/services']).toEqual({ 'app/repo': 1, 'app/handlers': 1 });
    expect([m.order, m.backEdges, m.impure, m.pure]).toEqual([[], [], [], []]);
    expect(m.outsideImports).toEqual([{ from: 'other/x.ts', to: 'app/repo/r.ts', layer: 'app/repo' }]);
    const md = renderArchitectureMaps(m);
    expect(md).toContain('## Modules');
    expect(md).toMatch(/app\/handlers +2 +3 +0 +typescript/);
    expect(md).toContain('- app/services → app/handlers  1');
    expect(md).not.toContain('Imports pointing back up');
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
      reach: true,
    });

    it('JSON: the exact path wins; only by-name reaches carry byNameHops and entriesByName', () => {
      const writes = Object.fromEntries(m.entries.map((e) => [e.id, e.writes!.filter((h) => h.sink !== e.fn)]));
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
      expect(md).toContain('table t1  ← a.ts:w1:1, 3 entry points (2 by name only)');
      expect(md).toContain('`~` after an entry: it reaches that write only through such a call');
    });
  });

  /**
   * Modules come from folders alone, deterministically: every file lands in a
   * folder that contains it, the scope's own direct files form one module, and
   * a folder holding more than 40% of the files is split while it has sub-folders.
   */
  describe('modules', () => {
    const grid = (spec: Record<string, number>) => Object.entries(spec).flatMap(([dir, n]) => Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`));
    it.each([
      ['top-level folders, none dominant', '.', { a: 3, b: 3, c: 3 }, { a: 3, b: 3, c: 3 }],
      ['a dominant folder is split, its direct files stay', '.', { 'pkg/x': 4, 'pkg/y': 4, pkg: 1, c: 2 }, { 'pkg/x': 4, 'pkg/y': 4, pkg: 1, c: 2 }],
      ['splits repeat while a folder still dominates', '.', { 'apps/api/src/a': 5, 'apps/api/src/b': 4, 'apps/web': 1, lib: 1 }, { 'apps/api/src/a': 5, 'apps/api/src/b': 4, 'apps/web': 1, lib: 1 }],
      ['below a scope, files directly in it are the scope', 'apps/api', { 'apps/api': 2, 'apps/api/x': 2, 'apps/api/y': 2 }, { 'apps/api': 2, 'apps/api/x': 2, 'apps/api/y': 2 }],
      ['a dominant folder without sub-folders stays whole', '.', { big: 9, small: 1 }, { big: 9, small: 1 }],
    ])('%s', (_name, dir, spec, expected) => {
      const paths = grid(spec);
      const mods = assignModules(paths, dir);
      const sizes: Record<string, number> = {};
      for (const p of paths) {
        const mod = mods.get(p)!;
        // Property: every file is in a folder that contains it (or the scope itself).
        expect(mod === '.' || mod === dir || p.startsWith(mod + '/')).toBe(true);
        sizes[mod] = (sizes[mod] ?? 0) + 1;
      }
      expect(sizes).toEqual(expected);
    });

    // Packages (folders with a manifest) are modules whatever their share; the nearest one wins.
    it.each([
      ['every package of a container is a module, under the 40% bar', '.', ['packages/a', 'packages/b', 'packages/c'],
        { 'packages/a': 2, 'packages/b': 2, 'packages/c': 2, src: 4 }, { 'packages/a': 2, 'packages/b': 2, 'packages/c': 2, src: 4 }],
      ['the nearest package wins', '.', ['apps/web', 'apps/web/sub'],
        { 'apps/web': 2, 'apps/web/sub': 2, 'apps/web/x': 1, lib: 6 }, { 'apps/web': 3, 'apps/web/sub': 2, lib: 6 }],
      ['a dominant package is split further', '.', ['apps/api'],
        { 'apps/api/src/a': 5, 'apps/api/src/b': 5, lib: 1 }, { 'apps/api/src/a': 5, 'apps/api/src/b': 5, lib: 1 }],
      ['the scope itself is never a package', 'pkg', ['pkg'],
        { 'pkg/a': 2, 'pkg/b': 2 }, { 'pkg/a': 2, 'pkg/b': 2 }],
    ])('%s', (_name, dir, packages, spec, expected) => {
      const paths = grid(spec);
      const mods = assignModules(paths, dir, new Set(packages));
      const sizes: Record<string, number> = {};
      for (const p of paths) sizes[mods.get(p)!] = (sizes[mods.get(p)!] ?? 0) + 1;
      expect(sizes).toEqual(expected);
    });

    it('scope-root files at the repo root form module "."', () => {
      expect(Object.fromEntries(assignModules(['a.ts', 'x/b.ts'], '.'))).toEqual({ 'a.ts': '.', 'x/b.ts': 'x' });
    });
  });

  it('markdown keeps map 3 an overview: capped lists, the full ones in JSON', () => {
    const n = 55;
    const src = Array.from({ length: n }, (_, i) => `export function w${i}() { fs.writeFileSync("x"); return db.insert(t${i}).values({}); }`).join('\n');
    const m = buildArchitectureMaps({
      directory: 'p', readSource: () => src,
      files: [file('p/a.ts', { functions: Array.from({ length: n }, (_, i) => fn(`w${i}`, i + 1, i + 1)) })],
    });
    expect(m.states.find((s) => s.state === 'file fs-op')!.writers).toHaveLength(n);
    const md = renderArchitectureMaps(m);
    expect(md).toContain('file fs-op  ← 55 writer fns\n');
    expect(md).toContain('    … 45 more\n');
    expect(md).toContain('… 15 more states with one writer');
    expect(md).toContain('Full lists: JSON `states`.');
  });

  /**
   * A table label names a table the code names — the builder's argument or the
   * `.from("…")` it chains on — never the write verb. A form that names no
   * table yields no table label.
   */
  describe('query-builder write labels', () => {
    const ROWS: Array<[string, string[]]> = [
      ['db.insert(users).values({})', ['table users']],
      ['tx.update(schema.users).set({})', ['table users']],
      ['await db.delete(\n    sessions\n  ).where(x)', ['table sessions']],
      ['supabase.from("assistant_messages").delete().eq("id", 1)', ['table assistant_messages']],
      ['supabase\n    .from("push_tokens")\n    .update({ n: 0 })', ['table push_tokens']],
      ["client.from('orders').upsert(row)", ['table orders']],
      ['admin.from(`audit_log`).insert(row)', ['table audit_log']],
      ['supabase.from(tableName).delete()', []],
      // Prisma names the table in the receiver: prisma.<model>.<write>({ … }).
      ['await prisma.order.delete({ where: { id } })', ['table order']],
      ['prisma.user.upsert({ where, create, update })', ['table user']],
      ['prisma.session.deleteMany({})', ['table session']],
      ['await tx.invoice.createMany({ data })', ['table invoice']],
      ['prisma.$transaction([])', []],
      ['db.delete()', []],
      ['map.delete(key)', []],
    ];
    it.each(ROWS)('%j → %j', (body, labels) => {
      const m = buildArchitectureMaps({
        directory: 'p', readSource: () => `export async function w() {\n  ${body};\n}\n`,
        files: [file('p/a.ts', { functions: [fn('w', 1, 3 + body.split('\n').length)] })],
      });
      const got = m.states.map((x) => x.state).filter((x) => x.startsWith('table '));
      expect(got).toEqual(labels);
      expect(got.some((x) => /^table (insert|update|delete|upsert)$/.test(x))).toBe(false);
    });
  });
});
