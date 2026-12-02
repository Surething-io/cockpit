/**
 * Architecture maps of one directory, in any language the index parses — the
 * mechanical facts a reviewer compares with the layering a repo declares:
 *
 *   1. imports between layers: back edges, impure layers, import cycles,
 *      fan-in / fan-out, who outside the directory imports which files;
 *   2. what each entry point (decorated handler, router registration, Next.js
 *      App Router `route.ts` method export, event `case` dispatch, program
 *      main) ends up writing, through the call graph;
 *   3. each written state and its writer functions.
 *
 * Leads, not evidence: calls are resolved by name, entry points and writes come
 * from a pattern table over the source. Pure — the caller supplies the edges
 * and a source reader.
 */
import type { EdgesFile } from '../projectGraph/edges';
import type { RouteEntry } from './nextRoutes';
import type { CallTarget } from '../projectGraph/edges';

export interface LayersSpec {
  /** Outermost layer first. */
  order: string[];
  /** Layer → globs over project-relative paths (`**` crosses directories). */
  layers: Record<string, string[]>;
  /** Layers that must not import other layers or write. */
  pure?: string[];
}

export interface MapsInput {
  directory: string;
  files: EdgesFile[];
  readSource: (path: string) => string | null;
  layers?: LayersSpec;
  /** Next.js route entries of the whole project (nextRoutes.ts); those that
   *  reach a function in the scope become entry points. */
  routes?: RouteEntry[];
  /** Call targets of a function outside the scope, from the whole index, so
   *  reachability does not stop at the scope boundary. Writes still come only
   *  from scope files. */
  outsideCalls?: (fn: string) => readonly CallTarget[];
  /** Files the request's test policy leaves out: no function in them is ever a
   *  node of a traversal, inside the scope or outside it (contract C3). */
  excluded?: (filePath: string) => boolean;
}

export interface EntryReach {
  id: string;
  fn: string;
  /** `byNameHops`: indexes i where via[i] → via[i+1] was matched by name only
   *  (receiver type unknown) — the path is a lead there, not a fact. Present
   *  only when no exact path reaches the sink: a shorter guess never hides one. */
  writes: Array<{ sink: string; writes: string[]; via: string[]; byNameHops?: number[] }>;
}

export interface ArchitectureMaps {
  directory: string;
  languages: string[];
  layersSource: 'declared' | 'guessed';
  order: string[];
  pure: string[];
  layerOf: Record<string, string>;
  layerMatrix: Record<string, Record<string, number>>;
  backEdges: Array<{ from: string; to: string; fromLayer: string; toLayer: string }>;
  impure: string[];
  cycles: string[][];
  fanIn: Array<[string, number]>;
  fanOut: Array<[string, number]>;
  /** Most complex functions in scope: `file#qname`, cyclomatic complexity, length in lines. */
  complexity: Array<{ fn: string; declLine: number; complexity: number; lines: number }>;
  outsideImports: Array<{ from: string; to: string; layer: string }>;
  entries: EntryReach[];
  /** `entriesByName`: the entries that reach this state only through a call
   *  matched by name (a subset of `entries`; absent when none). */
  states: Array<{ state: string; writers: Array<{ fn: string; declLine: number }>; entries: string[]; entriesByName?: string[] }>;
}

// ---------- pattern tables (one for every language) ----------

const WRITE_PATTERNS: Array<[RegExp, (m: RegExpMatchArray) => string | null]> = [
  [/\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+["'`]?([A-Za-z_][\w.]{2,})/g,
    (m) => (/^(only|the|set|all|and|for|with|from|when|then|this|that|row|rows|each|any)$/i.test(m[1]) ? null : 'table ' + m[1])],
  [/\bSELECT\s+\*\s+FROM\s+([a-z_]\w*)\s*\(/gi, (m) => 'rpc ' + m[1]],
  // Query builders only on a receiver that looks like a connection, so Map.delete is not a write.
  [/\b(?:\w*db|\w*Db|tx|trx|conn|knex|qb|em|prisma\.\w+|supabase\.from\([^)]*\))\s*\.(insert|update|delete|upsert)\(\s*([A-Za-z_]\w*)?/g,
    (m) => 'table ' + (m[2] ?? m[1])],
  [/\b(?:session|db|tx|conn|cursor)\.(add|add_all|merge|delete|commit|bulk_save_objects)\(/g, (m) => 'db ' + m[1]],
  [/\.(to_parquet|to_csv|to_sql|to_pickle|to_feather|write_text|write_bytes)\(/g, (m) => 'file ' + m[1]],
  [/\bopen\([^)]*["'][wa]b?\+?["']/g, () => 'file open-for-write'],
  [/\b(?:json|pickle|yaml|toml)\.dump\(/g, () => 'file dump'],
  [/\b(?:requests|httpx|session|client|axios)\.(post|put|patch|delete)\(/g, (m) => 'remote http.' + m[1]],
  [/\.(\w+)\.(create|update|cancel|del|voidInvoice|pay|release|finalizeInvoice|send|publish)\(/g,
    (m) => (/^(prototype|Object|Array|JSON|Promise|console|logger|log|res|req|router|app|map|set|self|os|path|_\w*)$/.test(m[1]) ? null : 'remote ' + m[1] + '.' + m[2])],
  [/\b(?:os\.(?:remove|rename|replace|unlink|makedirs)|shutil\.(?:move|rmtree|copy\w*)|fs\.(?:writeFile\w*|rm\w*|rename\w*|unlink\w*))\(/g,
    () => 'file fs-op'],
];

/** Python decorators: FastAPI / Flask / click / typer / schedulers / celery. */
const DECORATOR_RE = /^\s*@\s*([\w.]+)\.(get|post|put|patch|delete|route|websocket|command|task|scheduled_job|job|on_event|callback)\(\s*["']?([^"',)]*)/;
/** `router.get("/x", …, handler)` — Express, gin / echo / chi, net/http HandleFunc. */
const REGISTER_RE = /\b(?:router|app|r|e|mux|group|api|srv)\.(get|post|put|patch|delete|GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle)\(\s*["'`]([^"'`]+)["'`][^\n;]*?([A-Za-z_]\w*)\s*\)/;
/** `case "event.name": [await] handler(` — labels and call may span lines. */
const CASE_RE = /((?:case\s+["'][^"']+["']\s*:\s*)+)(?:\/\/[^\n]*\n\s*)*(?:return\s+)?(?:await\s+)?([A-Za-z_]\w*)\(/g;
const PROGRAM_RE = /if\s+__name__\s*==\s*["']__main__["']|^func\s+main\(\)/m;

const GUESSED_LAYERS: Array<[string, RegExp]> = [
  ['entry', /(^|\/)(routes?|controllers?|handlers?|views?|api|cli|commands?|cmd)(\/|\.|_|$)|(^|\/)(main|__main__|app|server|web)\.\w+$/],
  ['persistence', /(^|\/)(repositor(y|ies)|db|database|dal|persistence|storage|store|models?)(\/|\.|_|$)|repo\.\w+$/],
  ['util', /(^|\/)(utils?|helpers?|lib|common)(\/|\.|_|$)/],
  ['service', /(^|\/)(services?|use_?cases?|domain|application|core)(\/|\.|_|$)/],
];

export function globToRegExp(glob: string): RegExp {
  const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + glob.split('**').map((part) => part.split('*').map(esc).join('[^/]*')).join('.*') + '$');
}

export function buildArchitectureMaps(input: MapsInput): ArchitectureMaps {
  const { files, readSource } = input;
  const dir = input.directory.replace(/\/$/, '');
  const byPath = new Map(files.map((f) => [f.path, f]));

  // ---- layers ----
  const spec = input.layers;
  const order = spec?.order ?? ['entry', 'service', 'persistence', 'util'];
  const pure = new Set(spec?.pure ?? ['util']);
  const rules: Array<[string, RegExp]> = spec
    ? Object.entries(spec.layers).flatMap(([l, globs]) => globs.map((g): [string, RegExp] => [l, globToRegExp(g)]))
    : GUESSED_LAYERS;
  // Guessing matches below the scope (or below `src/` outside it): a repo prefix
  // such as `apps/api/` must not make every file look like an entry point.
  const layerPath = (p: string) => (spec ? p : dir && p.startsWith(dir + '/') ? p.slice(dir.length + 1) : p.replace(/^.*\bsrc\//, ''));
  const layerCache = new Map<string, string>();
  const layerOf = (p: string) => {
    let l = layerCache.get(p);
    if (l === undefined) {
      l = rules.find(([, re]) => re.test(layerPath(p)))?.[0] ?? 'other';
      layerCache.set(p, l);
    }
    return l;
  };
  const rank = (l: string) => { const i = order.indexOf(l); return i < 0 ? null : i; };

  // ---- source ----
  const lineCache = new Map<string, string[]>();
  const lines = (p: string) => {
    let ls = lineCache.get(p);
    if (!ls) { ls = (readSource(p) ?? '').split('\n'); lineCache.set(p, ls); }
    return ls;
  };

  // ---- functions, calls, writes ----
  const key = (file: string, q: string) => `${file}#${q}`;
  const fns = new Map<string, EdgesFile['functions'][number] & { file: string }>();
  for (const f of files) for (const fn of f.functions) fns.set(key(f.path, fn.qualifiedName), { file: f.path, ...fn });
  const calls = new Map<string, Set<string>>();
  /** `from\0to` hops the index matched by name only. */
  const guessed = new Set<string>();
  for (const f of files) for (const c of f.calls) {
    const k = key(f.path, c.from);
    let s = calls.get(k);
    if (!s) { s = new Set(); calls.set(k, s); }
    s.add(key(c.toFile, c.to));
    if (c.byName) guessed.add(`${k}\0${key(c.toFile, c.to)}`);
  }
  const sinks = new Map<string, string[]>();
  for (const [k, fn] of fns) {
    if (fn.kind === 'class') continue;
    const body = lines(fn.file).slice(fn.startLine - 1, fn.endLine).join('\n');
    const w = new Set<string>();
    for (const [re, label] of WRITE_PATTERNS) for (const m of body.matchAll(re)) { const l = label(m); if (l) w.add(l); }
    if (w.size) sinks.set(k, [...w]);
  }

  // ---- entry points ----
  const entries: Array<{ id: string; fn: string }> = [];
  const importedOwner = (f: EdgesFile, name: string) =>
    f.imports.map((t) => byPath.get(t)).find((t) => t?.functions.some((x) => x.qualifiedName === name));
  const enclosing = (f: EdgesFile, line: number) => {
    let best: EdgesFile['functions'][number] | null = null;
    for (const fn of f.functions) if (fn.kind !== 'class' && fn.startLine <= line && line <= fn.endLine && (!best || fn.startLine >= best.startLine)) best = fn;
    return best;
  };
  const resolveName = (f: EdgesFile, name: string, line?: number): string | null => {
    if (f.functions.some((x) => x.qualifiedName === name)) return key(f.path, name);
    // A handler named at top level (a routes file) has no call edge: find it in the files this one imports.
    const owner = importedOwner(f, name);
    if (owner) return key(owner.path, name);
    if (line === undefined) return null;
    const host = enclosing(f, line);
    return host ? [...(calls.get(key(f.path, host.qualifiedName)) ?? [])].find((k) => k.endsWith('#' + name)) ?? null : null;
  };
  for (const f of files) {
    const ls = lines(f.path);
    ls.forEach((text, i) => {
      const d = text.match(DECORATOR_RE);
      if (d) {
        const fn = f.functions.find((x) => x.kind !== 'class' && x.startLine <= i + 1 && i + 1 <= x.declLine);
        if (fn) entries.push({ id: `${d[2].toUpperCase()} ${d[3] || fn.qualifiedName}`, fn: key(f.path, fn.qualifiedName) });
      }
      const r = text.match(REGISTER_RE);
      if (r) {
        const target = resolveName(f, r[3], i + 1);
        if (target) entries.push({ id: `${r[1].toUpperCase()} ${r[2]}`, fn: target });
      }
    });
    const src = ls.join('\n');
    for (const m of src.matchAll(CASE_RE)) {
      const labels = [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
      if (!labels.some((l) => l.includes('.') || /^[A-Z][A-Z0-9_]+$/.test(l))) continue; // return codes, not events
      const target = resolveName(f, m[2]);
      if (target) entries.push({ id: `event ${labels.join(' | ')}`, fn: target });
    }
    if (PROGRAM_RE.test(src)) {
      const main = f.functions.find((x) => /^(main|cli|run)$/.test(x.qualifiedName));
      if (main) entries.push({ id: `program ${f.path}`, fn: key(f.path, main.qualifiedName) });
    }
  }

  // Reachability runs over the whole index: scope functions use this map's
  // edges, functions outside it the index's (`outsideCalls`). An entry belongs to
  // the map when it reaches a function in the scope (contract C4); a Next.js
  // route entry (nextRoutes.ts) is kept on exactly that condition, however many
  // layers outside the scope lie between it and the scope.
  const fileOf = (k: string) => k.slice(0, k.indexOf('#'));
  const inScope = (k: string) => byPath.has(fileOf(k));
  // The one place the test policy meets the call graph: a node in a left-out
  // file is never visited, whichever side of the scope it is on.
  const walkable = (k: string) => !input.excluded?.(fileOf(k));
  /** Call targets of `k`, each with whether the index matched it by name only. */
  const next = (k: string): Array<[string, boolean]> => {
    if (inScope(k)) return [...(calls.get(k) ?? [])].map((to) => [to, guessed.has(`${k}\0${to}`)]);
    return (input.outsideCalls?.(k) ?? []).map((t) => {
      if (t.byName) guessed.add(`${k}\0${t.to}`);
      return [t.to, !!t.byName];
    });
  };
  const byNameHops = (via: string[]) => via.slice(1).flatMap((to, i) => (guessed.has(`${via[i]}\0${to}`) ? [i] : []));
  /** A path to every function reachable from `start`. Exact hops are walked
   *  first, so a node gets a path with a by-name hop only when no exact path
   *  (within `max`) reaches it: `byNameHops` on a reach means "by name only". */
  const reach = (start: string, max = 14) => {
    const seen = new Map<string, string[]>(walkable(start) ? [[start, [start]]] : []);
    const walk = (queue: string[], viaGuesses: boolean) => {
      while (queue.length) {
        const cur = queue.shift()!;
        const path = seen.get(cur)!;
        if (path.length > max) continue;
        for (const [nx, guess] of next(cur)) {
          if ((viaGuesses || !guess) && !seen.has(nx) && walkable(nx)) { seen.set(nx, [...path, nx]); queue.push(nx); }
        }
      }
    };
    walk([...seen.keys()], false);
    walk([...seen.keys()], true);
    return seen;
  };
  for (const r of input.routes ?? []) {
    if ([...reach(r.fn).keys()].some(inScope)) entries.push({ id: `${r.method} ${r.url}`, fn: r.fn });
  }
  const entryReach: EntryReach[] = entries.map((e) => {
    const writes: EntryReach['writes'] = [];
    for (const [k, via] of reach(e.fn)) {
      const w = sinks.get(k);
      if (!w) continue;
      const hops = byNameHops(via);
      writes.push({ sink: k, writes: w, via, ...(hops.length ? { byNameHops: hops } : {}) });
    }
    return { ...e, writes };
  });

  // ---- map 1 ----
  const edges = files.flatMap((f) => f.imports.map((to) => ({ from: f.path, to })));
  const layerMatrix: Record<string, Record<string, number>> = {};
  for (const e of edges) {
    const a = layerOf(e.from), b = layerOf(e.to);
    layerMatrix[a] ??= {};
    layerMatrix[a][b] = (layerMatrix[a][b] ?? 0) + 1;
  }
  const backEdges = edges.flatMap((e) => {
    const fromLayer = layerOf(e.from), toLayer = layerOf(e.to);
    const a = rank(fromLayer), b = rank(toLayer);
    return a !== null && b !== null && b < a ? [{ ...e, fromLayer, toLayer }] : [];
  });
  const impure = files.filter((f) => pure.has(layerOf(f.path))).flatMap((f) => [
    ...f.imports.filter((t) => !pure.has(layerOf(t)) && rank(layerOf(t)) !== null).map((t) => `${f.path} imports ${t}`),
    ...f.functions.flatMap((fn) => {
      const w = sinks.get(key(f.path, fn.qualifiedName));
      return w ? [`${f.path}:${fn.declLine} ${fn.qualifiedName} writes ${w.join(', ')}`] : [];
    }),
  ]);
  const fanInMap = new Map<string, number>();
  for (const e of edges) if (byPath.has(e.to)) fanInMap.set(e.to, (fanInMap.get(e.to) ?? 0) + 1);

  // ---- map 3 ----
  const byState = new Map<string, { fns: Set<string>; entries: Set<string>; exact: Set<string> }>();
  for (const [s, ws] of sinks) for (const w of ws) {
    let v = byState.get(w);
    if (!v) { v = { fns: new Set(), entries: new Set(), exact: new Set() }; byState.set(w, v); }
    v.fns.add(s);
  }
  // An entry reaches a state by name only when every sink through which it does is a guess.
  for (const e of entryReach) for (const h of e.writes) for (const w of h.writes) {
    const v = byState.get(w);
    v?.entries.add(e.id);
    if (!h.byNameHops) v?.exact.add(e.id);
  }

  return {
    directory: dir || '.',
    languages: [...new Set(files.map((f) => f.language))].sort(),
    layersSource: spec ? 'declared' : 'guessed',
    order,
    pure: [...pure],
    layerOf: Object.fromEntries(files.map((f) => [f.path, layerOf(f.path)])),
    layerMatrix,
    backEdges,
    impure,
    cycles: findCycles(files, byPath).map((c) => c.sort()),
    fanIn: [...fanInMap].sort((a, b) => b[1] - a[1]).slice(0, 10),
    fanOut: files.map((f): [string, number] => [f.path, f.imports.length]).sort((a, b) => b[1] - a[1]).slice(0, 10),
    complexity: files
      .flatMap((f) => f.functions.flatMap((fn) => (fn.complexity === undefined ? [] : [{
        fn: key(f.path, fn.qualifiedName), declLine: fn.declLine, complexity: fn.complexity, lines: fn.endLine - fn.startLine + 1,
      }])))
      .sort((a, b) => b.complexity - a.complexity || b.lines - a.lines)
      .slice(0, 15),
    outsideImports: files.flatMap((f) => f.importedFromOutside.map((from) => ({ from, to: f.path, layer: layerOf(f.path) }))),
    entries: entryReach,
    states: [...byState]
      .map(([state, v]) => ({
        state,
        writers: [...v.fns].sort().map((fn) => ({ fn, declLine: fns.get(fn)!.declLine })),
        entries: [...v.entries].sort(),
        ...(v.entries.size > v.exact.size ? { entriesByName: [...v.entries].filter((e) => !v.exact.has(e)).sort() } : {}),
      }))
      .sort((a, b) => b.writers.length - a.writers.length || b.entries.length - a.entries.length),
  };
}

/** Strongly connected components of size > 1 over imports inside the directory (Tarjan, iterative). */
function findCycles(files: EdgesFile[], byPath: Map<string, EdgesFile>): string[][] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  const succ = (v: string) => byPath.get(v)!.imports.filter((x) => byPath.has(x));
  for (const root of files.map((f) => f.path)) {
    if (index.has(root)) continue;
    const work: Array<{ v: string; i: number }> = [{ v: root, i: 0 }];
    index.set(root, next); low.set(root, next); next++; stack.push(root); onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      const ws = succ(frame.v);
      if (frame.i < ws.length) {
        const w = ws[frame.i++];
        if (!index.has(w)) {
          index.set(w, next); low.set(w, next); next++; stack.push(w); onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) low.set(frame.v, Math.min(low.get(frame.v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) { const parent = work[work.length - 1].v; low.set(parent, Math.min(low.get(parent)!, low.get(frame.v)!)); }
      if (low.get(frame.v) === index.get(frame.v)) {
        const comp: string[] = [];
        let w: string;
        do { w = stack.pop()!; onStack.delete(w); comp.push(w); } while (w !== frame.v);
        if (comp.length > 1) out.push(comp);
      }
    }
  }
  return out;
}

/** Markdown for a reviewer: the three maps, the open question, and what they cannot see. */
/** `notes` are scope caveats from the caller (e.g. test files left out), printed under the header. */
export function renderArchitectureMaps(m: ArchitectureMaps, notes: readonly string[] = []): string {
  const out: string[] = [];
  const p = (s = '') => out.push(s);
  // Display only: a destructuring declaration's name is its multi-line pattern text.
  const fnName = (k: string) => k.slice(k.indexOf('#') + 1).replace(/\s+/g, ' ');
  // A hop matched by name only reads `~>`: the path is a lead there, not a fact.
  const chain = (h: EntryReach['writes'][number]) => h.via.map(fnName)
    .reduce((acc, name, i) => (i === 0 ? name : `${acc} ${h.byNameHops?.includes(i - 1) ? '~>' : '→'} ${name}`), '');
  p(`# Architecture maps — ${m.directory}`);
  p(`${Object.keys(m.layerOf).length} indexed files (${m.languages.join(', ')}). Layers: ${m.layersSource === 'declared' ? 'from the declared layering passed in' : 'GUESSED from directory names — pass the repo’s declared layering as `layers`'}.`);
  p('Leads, not evidence.');
  for (const note of notes) p(note);
  p();
  p('## Map 1 — imports between layers');
  p();
  const ls = [...m.order, 'other'];
  p('```');
  p('from \\ to   ' + ls.map((l) => l.slice(0, 11).padStart(12)).join(''));
  for (const a of ls) p(a.slice(0, 11).padEnd(12) + ls.map((b) => String(m.layerMatrix[a]?.[b] ?? '').padStart(12)).join(''));
  p('```');
  p();
  p(`Imports pointing back up the order ${m.order.join(' → ')}:`);
  for (const e of m.backEdges.slice(0, 40)) p(`- ${e.fromLayer} → ${e.toLayer}: ${e.from} → ${e.to}`);
  if (!m.backEdges.length) p('- none');
  p();
  p(`Pure layers (${m.pure.join(', ')}) importing others or writing:`);
  for (const x of m.impure.slice(0, 30)) p('- ' + x);
  if (!m.impure.length) p('- none');
  p();
  p(`Import cycles inside the scope: ${m.cycles.length || 'none'}`);
  for (const c of m.cycles) p(`- {${c.join(', ')}} — ${c.length} files reaching each other (a set, not a path)`);
  p();
  p('Fan-in: ' + m.fanIn.map(([f, n]) => `${f} ${n}`).join(' · '));
  p('Fan-out: ' + m.fanOut.map(([f, n]) => `${f} ${n}`).join(' · '));
  if (m.complexity.length) {
    p();
    p('Most complex functions (cyclomatic, lines) — where decisions pile up:');
    for (const c of m.complexity) p(`- ${c.fn.replace('#', ':')}:${c.declLine}  ${c.complexity} · ${c.lines} lines`);
  }
  const rankOf = (l: string) => m.order.indexOf(l);
  const inner = m.outsideImports.filter((o) => rankOf(o.layer) !== 0).sort((a, b) => rankOf(b.layer) - rankOf(a.layer));
  p();
  p(`Imported from outside the scope: ${m.outsideImports.length} edges. Into layers other than the outermost:`);
  for (const o of inner.slice(0, 30)) p(`- ${o.from} → ${o.to} (${o.layer})`);
  p();
  p('## Map 2 — what each entry point ends up writing');
  p();
  p(`${m.entries.length} entry points found (decorated handlers, router registrations, Next.js route exports, event \`case\` dispatch, program main).`);
  p();
  // entry id → whether it reaches the sink only by name
  const bySink = new Map<string, { writes: string[]; entries: Map<string, boolean> }>();
  for (const e of m.entries) for (const h of e.writes) {
    let v = bySink.get(h.sink);
    if (!v) { v = { writes: h.writes, entries: new Map() }; bySink.set(h.sink, v); }
    v.entries.set(e.id, !!h.byNameHops);
  }
  let shownGuess = false;
  const byNameNote = (n: number) => (n ? ` (${n} by name only)` : '');
  p('Writes reached from more than one entry point:');
  p('```');
  for (const [s, v] of [...bySink].sort((a, b) => b[1].entries.size - a[1].entries.size)) {
    if (v.entries.size < 2) continue;
    const guesses = [...v.entries.values()].filter(Boolean).length;
    if (guesses) shownGuess = true;
    p(`${s}  [${v.writes.join(', ')}]  ← ${v.entries.size} entries${byNameNote(guesses)}`);
    p('    ' + [...v.entries].sort((a, b) => a[0].localeCompare(b[0])).map(([id, g]) => (g ? `${id} ~` : id)).join(' · '));
  }
  p('```');
  const reads = m.entries.filter((e) => /^(GET|WEBSOCKET) /.test(e.id) && e.writes.length);
  if (reads.length) {
    p();
    p('Read-only verbs that reach a write:');
    for (const e of reads) {
      // An exact reach first, then the shortest path.
      const h = e.writes.reduce((a, b) => (Number(!!a.byNameHops) - Number(!!b.byNameHops) || a.via.length - b.via.length) <= 0 ? a : b);
      if (h.byNameHops) shownGuess = true;
      p(`- ${e.id} → ${chain(h)}  [${h.writes.join(', ')}]`);
    }
  }
  if (shownGuess) {
    p('(`~>` = a call matched by name only, its receiver\'s type unknown: check that hop before trusting the path.'
      + ' `~` after an entry: it reaches that write only through such a call.)');
  }
  p();
  p(`Entry points reaching no write: ${m.entries.filter((e) => !e.writes.length).map((e) => e.id).join(' · ') || 'none'}`);
  p();
  p('## Map 3 — state ← writers (states with two or more writers or entry points)');
  p();
  p('```');
  for (const s of m.states) {
    if (s.writers.length < 2 && s.entries.length < 2) continue;
    p(`${s.state}  ← ${s.writers.length} writer fns, ${s.entries.length} entry points${byNameNote(s.entriesByName?.length ?? 0)}`);
    for (const w of s.writers) p(`    ${w.fn.replace('#', ':')}:${w.declLine}`);
  }
  p('```');
  p();
  p('Open question for the reviewer: for each state with several writers, which write a fresh read of the');
  p('source and which write a stale copy (an event payload, an earlier response, a cache)? Not mechanical.');
  p();
  p('Not seen: calls the index cannot resolve by name (methods on unknown receivers, dynamic dispatch, callbacks');
  p('passed as values, Python imports inside function bodies and module-alias calls), writes outside the pattern');
  p('table, entry points registered outside the scope.');
  return out.join('\n');
}
