/**
 * Contracts every cg endpoint is held to, tested per contract rather than per
 * endpoint, so an endpoint that skips one fails here instead of in review:
 *
 *   C2  agent-facing boolean inputs are strict on every transport: true / false
 *       / 1 / 0 (in JSON also as booleans and numbers). Only an ABSENT input takes
 *       the default — a missing query parameter, a missing JSON field; any other
 *       value, JSON null and "" included, is a 400.
 *   C3  the request's test policy decides what a query sees: a file it leaves
 *       out is never listed, and a function in it is never a node a traversal
 *       visits (wherever it sits on a call chain). Left-out scope files are
 *       reported in `filtered`.
 *   C4  an entry belongs to the maps of `path` when, in the whole index call
 *       graph, it reaches a function in `path`; only writes in `path` show.
 *
 * T0 keeps the table complete: every endpoint directory must be listed, with
 * its contracts or the recorded reason it is exempt.
 * T1 keeps what users read in step with it: every agent-facing endpoint is a
 * row of the /cg skill's question table (its last cell names the codegraph
 * verb) and a `cockpit codegraph` verb in the CLI registry
 * (bin/cli/registry.mjs) — so neither can silently drift; and the CLI help
 * names every test-file convention the index applies (TEST_FILE_CONVENTIONS).
 */
import { execFileSync } from 'node:child_process';
import { promises as fs, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';
import { TEST_FILE_CONVENTIONS } from '../../codeMap/projectGraph/testFiles';

type Handler = (req: Request) => Promise<Response>;
type Module = { GET?: Handler; POST?: Handler };
interface Contract {
  load: () => Promise<Module>;
  /** Query parameters that make an otherwise valid request. */
  base?: Record<string, string>;
  /** C2: strict booleans, per transport (POST takes them in the JSON body). */
  bools?: string[];
  postBools?: string[];
  /** C3: walks project files; returns the paths a response mentions. */
  files?: (body: Record<string, unknown>) => string[];
  /** Why the endpoint is outside these contracts (kept explicit, not silent). */
  exempt?: string;
  /** Serves the UI only: not in the /cg skill or the CLI (T1). */
  uiOnly?: true;
}

const symbolPaths = (key: string) => (b: Record<string, unknown>) =>
  ((b[key] ?? []) as Array<{ filePath?: string; target?: { filePath: string } }>).map(s => s.filePath ?? s.target!.filePath);

const CONTRACTS: Record<string, Contract> = {
  search: { load: () => import('./search'), base: { q: 'helperRun' }, bools: ['excludeTests', 'explainTests', 'includeLiterals'],
    files: b => [...symbolPaths('files')(b), ...symbolPaths('symbols')(b)] },
  symbols: { load: () => import('./symbols'), bools: ['excludeTests', 'explainTests', 'includeSynthetic'], files: symbolPaths('symbols') },
  edges: { load: () => import('./edges'), bools: ['excludeTests', 'explainTests'],
    files: b => (b.files as Array<{ path: string }>).map(f => f.path) },
  maps: { load: () => import('./maps'), bools: ['excludeTests', 'explainTests', 'reach'], files: b => Object.keys(b.layerOf as object) },
  clones: { load: () => import('./clones'), bools: ['excludeTests', 'explainTests'],
    files: b => (b.groups as Array<{ members: Array<{ filePath: string }> }>).flatMap(g => g.members.map(m => m.filePath)) },
  crap: { load: () => import('./crap'), bools: ['excludeTests', 'explainTests'], files: symbolPaths('functions') },
  affected: { load: () => import('./affected'), base: { files: 'pkg/core.ts' }, bools: ['includeAll'], postBools: ['includeAll'] },
  callers: { load: () => import('./callers'), exempt: 'registered: relation endpoints do not apply the test policy yet' },
  callees: { load: () => import('./callees'), exempt: 'registered: relation endpoints do not apply the test policy yet' },
  impact: { load: () => import('./impact'), exempt: 'registered: relation endpoints do not apply the test policy yet' },
  related: { load: () => import('./related'), exempt: 'registered: relation endpoints do not apply the test policy yet' },
  file: { load: () => import('./file'), exempt: 'one named file; no file set, no boolean input' },
  coedit: { load: () => import('./coedit'), exempt: 'one named file from git history; no boolean input' },
  'file-functions': { load: () => import('./file-functions'), exempt: 'Code Map UI only, not an agent-facing endpoint', uiOnly: true },
};

let cwd: string;
async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), content);
}
async function call(name: string, params: Record<string, string> = {}, post?: Record<string, unknown>) {
  const mod = await CONTRACTS[name].load();
  const url = `http://localhost/api/projectGraph/${name}?${new URLSearchParams({ cwd, ...CONTRACTS[name].base, ...params })}`;
  const res = post
    ? await mod.POST!(new Request(url, { method: 'POST', body: JSON.stringify({ cwd, files: ['pkg/core.ts'], ...post }) }))
    : await mod.GET!(new Request(url));
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

beforeAll(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-contracts-'));
  execFileSync('git', ['init', '-q'], { cwd });
  // helper.ts is not a test by convention; the requests below mark it as one.
  const fn = (name: string) => `export function ${name}(a: number) {\n  if (a > 2) { return a * 2; }\n  const b = a + 1;\n  return b > 3 ? b : a;\n}\n`;
  await write('pkg/core.ts', `import { helperRun } from './helper';\n${fn('coreRun')}export function useHelper() { return helperRun(1); }\n`);
  await write('pkg/helper.ts', fn('helperRun'));
  // C4: an outside route reaching a write in pkg through outside middle layers.
  await write('pkg/store.ts', 'export function save() { return db.insert(orders).values({}); }\nexport function unrelated() { return 1; }\n');
  await write('lib/facade.ts', "import { save } from '../pkg/store';\nexport function run() { return save(); }\n");
  await write('lib/outer.ts', "import { run } from './facade';\nexport function outer() { return run(); }\n");
  await write('lib/elsewhere.ts', 'export function nothing() { return 1; }\n');
  await write('src/app/api/one/route.ts', "import { run } from '../../../../lib/facade';\nexport async function GET() { return run(); }\n");
  await write('src/app/api/two/route.ts', "import { outer } from '../../../../lib/outer';\nexport async function POST() { return outer(); }\n");
  await write('src/app/api/none/route.ts', "import { nothing } from '../../../../lib/elsewhere';\nexport async function GET() { return nothing(); }\n");
  // C3 chains: a test-classified function inside the scope, and one outside it, between an entry and a write.
  await write('pkg/entry.ts', "import { bridge } from './bridge.test';\nexport function entry() { return bridge(); }\n");
  await write('pkg/bridge.test.ts', "import { save } from './store';\nexport function bridge() { return save(); }\n");
  await write('lib/via.ts', "import { save } from '../pkg/store';\nexport function via() { return save(); }\n");
  await write('src/app/api/inner/route.ts', "import { entry } from '../../../../pkg/entry';\nexport async function GET() { return entry(); }\n");
  await write('src/app/api/outer/route.ts', "import { via } from '../../../../lib/via';\nexport async function GET() { return via(); }\n");
});
afterAll(async () => { invalidateIndex(cwd); await fs.rm(cwd, { recursive: true, force: true }); });

describe('T0 contract table', () => {
  it('lists every cg endpoint, each with its contracts or a recorded exemption', () => {
    const routes = readdirSync(path.resolve('src/app/api/projectGraph'), { withFileTypes: true })
      .filter(d => d.isDirectory()).map(d => d.name).sort();
    expect(Object.keys(CONTRACTS).sort()).toEqual(routes);
    for (const [name, c] of Object.entries(CONTRACTS)) expect(Boolean(c.exempt) !== Boolean(c.bools || c.files), name).toBe(true);
  });
});

describe('T1 what users read lists every agent-facing endpoint', () => {
  const agentFacing = Object.entries(CONTRACTS).filter(([, c]) => !c.uiOnly).map(([name]) => name);
  it('the /cg skill has a question-table row for each', async () => {
    const skill = await fs.readFile(path.resolve('skills/cg/SKILL.md'), 'utf8');
    // The last cell names the command: `G search X`, `G callers X` … (the verbs carry the endpoint names).
    const rows = new Set([...skill.matchAll(/^\|[^\n]*\|\s*`G ([a-z-]+)\b[^|\n]*\|\s*$/gm)].map(m => m[1]));
    for (const name of agentFacing) expect(rows.has(name), name).toBe(true);
  });
  it('the CLI has a codegraph verb calling each', async () => {
    const registry = await import(pathToFileURL(path.resolve('bin/cli/registry.mjs')).href) as {
      findDomain: (name: string) => { collection: Array<{ verb: string; endpoint?: { path: string } }> };
    };
    const called = new Set(registry.findDomain('codegraph').collection.map(v => v.endpoint?.path));
    for (const name of agentFacing) expect(called.has(`/api/projectGraph/${name}`), name).toBe(true);
  });
  it('the CLI help names every test-file convention the index applies', async () => {
    const help = await import(pathToFileURL(path.resolve('bin/cli/help/codegraph.mjs')).href) as {
      verbs: Record<string, { flags?: [string, string][] }>;
    };
    const text = (help.verbs.search.flags ?? []).map(([, d]) => d).join(' ');
    for (const c of TEST_FILE_CONVENTIONS) expect(text, c).toContain(c);
  });
});

describe('C2 strict booleans on every transport', () => {
  const ABSENT = Symbol('absent');
  // Every JSON value type, plus the query-string spellings; valid ones listed per transport.
  const VALUES: unknown[] = [ABSENT, null, '', 'true', 'false', '1', '0', 'TRUE', 'yes', 'true ', true, false, 1, 0, 2, -1, 0.5, {}, [], [true]];
  const valid = (transport: 'GET' | 'POST', v: unknown) => v === ABSENT
    || ['true', 'false', '1', '0'].includes(v as string)
    || (transport === 'POST' && [true, false, 1, 0].includes(v as never));
  const cases = Object.entries(CONTRACTS).flatMap(([name, c]) => [
    ...(c.bools ?? []).map(field => ({ name, field, transport: 'GET' as const })),
    ...(c.postBools ?? []).map(field => ({ name, field, transport: 'POST' as const })),
  ]);
  // Each accepted value is a real query, and every query re-verifies the index
  // against the workspace (measured 0.2–1.2 s under a parallel run); a case
  // makes 5–9 of them, so it gets more than the default 5 s.
  it.each(cases)('$name $transport $field', { timeout: 30_000 }, async ({ name, field, transport }) => {
    for (const v of VALUES) {
      // A query string carries text only: a JSON value reaches it as its String().
      if (transport === 'GET' && v !== null && typeof v === 'object') continue;
      const res = transport === 'GET'
        ? await call(name, v === ABSENT ? {} : { [field]: String(v) })
        : await call(name, {}, v === ABSENT ? {} : { [field]: v });
      const label = `${field}=${v === ABSENT ? '(absent)' : JSON.stringify(v)}`;
      // In a query string null / numbers arrive as text: "null", "2", "0.5" are invalid, "1" / "0" valid.
      const ok = transport === 'GET' ? valid('GET', v === ABSENT ? v : String(v)) : valid('POST', v);
      expect(res.status, label).toBe(ok ? 200 : 400);
    }
  });
});

describe('C3 the test policy decides what a query sees', () => {
  const cases = Object.entries(CONTRACTS).filter(([, c]) => c.files).map(([name]) => ({ name }));
  /** Every string in a response, with its JSON path. */
  const strings = (v: unknown, at = ''): Array<[string, string]> =>
    typeof v === 'string' ? [[at, v]]
      : Array.isArray(v) ? v.flatMap((x, i) => strings(x, `${at}[${i}]`))
        : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [...strings(k, `${at}.${k}<key>`), ...strings(x, `${at}.${k}`)])
          : [];
  // Fields that list paths but are not this query's view of the project — each with its reason.
  const NOT_QUERY_OUTPUT: Array<[RegExp, string]> = [
    [/^\.filtered\.testFiles/, 'the report of what was left out'],
    [/^\.excludedFiles/, 'index coverage metadata: files the index itself skipped'],
    [/^\.reports/, 'coverage report files, not project sources'],
  ];
  // "Never listed" taken literally: the marked file — imported and called by
  // production code here (core.ts → helper.ts) — appears in no string of the
  // response, under any field, present or future.
  it.each(cases)('$name lists a path test=<glob> marks nowhere in its response', async ({ name }) => {
    const scope = { path: 'pkg', minNodes: '5', minLines: '2' };
    const mentions = (body: unknown) => strings(body)
      .filter(([at, s]) => s.includes('pkg/helper.ts') && !NOT_QUERY_OUTPUT.some(([re]) => re.test(at)))
      .map(([at]) => at);
    const plain = await call(name, scope);
    expect(plain.status).toBe(200);
    // Control: unmarked, the file is part of what the query sees (clones only lists matching groups).
    if (name !== 'clones') expect(mentions(plain.body).length).toBeGreaterThan(0);
    const marked = await call(name, { ...scope, test: 'pkg/helper.ts', explainTests: 'true' });
    expect(mentions(marked.body)).toEqual([]);
    expect(marked.body.filtered.testFiles).toContainEqual({ filePath: 'pkg/helper.ts', rule: 'test pkg/helper.ts' });
  });

  it('maps: counts derived from edges (fan-out, layer matrix) leave the marked file out too', async () => {
    const fanOut = async (params: Record<string, string>) =>
      Object.fromEntries((await call('maps', { path: 'pkg', ...params })).body.fanOut)['pkg/core.ts'] ?? 0;
    // core.ts imports helper.ts; marked as a test, that edge is not counted.
    expect(await fanOut({ test: 'pkg/helper.ts' })).toBe((await fanOut({})) - 1);
  });

  it('maps: a route file the request marks as a test is not an entry', async () => {
    const ids = async (params: Record<string, string>) => (await call('maps', { path: 'pkg', ...params })).body.entries.map((e: { id: string }) => e.id);
    expect(await ids({})).toContain('GET /api/one');
    expect(await ids({ test: 'src/app/api/one/**' })).not.toContain('GET /api/one');
  });

  it('maps: a left-out function is never a traversal node, at any position of a chain', async () => {
    const writes = async (params: Record<string, string>) => {
      const { body } = await call('maps', { path: 'pkg', reach: 'true', ...params });
      return Object.fromEntries(body.entries.map((e: { id: string; writes: Array<{ sink: string }> }) => [e.id, e.writes.map(w => w.sink)]));
    };
    // Control: with tests kept, both chains reach the write.
    const kept = await writes({ excludeTests: 'false', test: 'lib/via.ts' });
    expect(kept['GET /api/inner']).toEqual(['pkg/store.ts#save']);
    expect(kept['GET /api/outer']).toEqual(['pkg/store.ts#save']);
    // Inside the scope: route → pkg/entry → pkg/bridge.test (left out) ✗ save.
    // Outside it: route → lib/via (marked by test=) ✗ save, so the route never reaches pkg.
    const dropped = await writes({ test: 'lib/via.ts' });
    expect(dropped['GET /api/inner']).toEqual([]);
    expect(dropped['GET /api/outer']).toBeUndefined();
    const { body } = await call('maps', { path: 'pkg', test: 'lib/via.ts', reach: 'true' });
    expect(body.states.flatMap((s: { entries: string[] }) => s.entries)).not.toContain('GET /api/inner');
  });

  it('affected: test / notTest decide which reachable files are tests', async () => {
    const tests = async (params: Record<string, string>) => (await call('affected', { files: 'pkg/helper.ts', ...params })).body.testFiles;
    expect(await tests({})).toEqual([]);
    expect(await tests({ test: 'pkg/core.ts' })).toEqual(['pkg/core.ts']);
  });
});

describe('C4 maps membership follows reachability in the whole index', () => {
  it('an outside entry belongs to the scope it reaches, however many outside layers it crosses', async () => {
    const { body } = await call('maps', { path: 'pkg', reach: 'true' });
    const entries = Object.fromEntries(body.entries.map((e: { id: string; writes: Array<{ via: string[]; writes: string[] }> }) => [e.id, e.writes]));
    expect(entries['GET /api/one']).toEqual([{ sink: 'pkg/store.ts#save', writes: ['table orders'],
      via: ['src/app/api/one/route.ts#GET', 'lib/facade.ts#run', 'pkg/store.ts#save'] }]);
    expect(entries['POST /api/two'][0].via).toEqual(['src/app/api/two/route.ts#POST', 'lib/outer.ts#outer', 'lib/facade.ts#run', 'pkg/store.ts#save']);
    // Reaches nothing in pkg: not part of its maps.
    expect(entries['GET /api/none']).toBeUndefined();
  });
});
