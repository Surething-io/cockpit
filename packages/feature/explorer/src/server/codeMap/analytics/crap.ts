/**
 * Per-function coverage and CRAP from a coverage report that already exists.
 * cg never runs tests: whoever runs them (the engineer, rf's fix mode) asks the
 * test runner for a report, and this reads it.
 *
 *   CRAP = CC² × (1 − coverage)³ + CC
 *
 * CC is the index's cyclomatic complexity (codeMap/complexity.ts). Coverage
 * measures whether tests CALLED a function, not whether loading its module
 * DEFINED it — defining runs the declaration line, decorators and default
 * values without running the body. So:
 *   - a function record with zero calls (LCOV `FNDA:0`) means coverage 0. A
 *     record belongs to the smallest function containing its whole range: V8
 *     records the declaration line, coverage.py the body's first..last line;
 *   - otherwise the body counts: lines after the declaration line (all of a
 *     one-line function), branch records there when there are any (as crapper
 *     does), line records otherwise. A line belongs to the smallest function
 *     containing it, so a nested function's body is its own. The declaration
 *     line's branch records count too when the body itself starts there
 *     (`=> a && b`, `{ if (x) …`), as the index records it (`bodyLine`):
 *     V8 puts every function's entry block on that line, so it cannot count
 *     by default.
 *
 * Formats: LCOV (`SF:` / `FN:` / `FNDA:` / `DA:` / `BRDA:` — vitest, jest, c8,
 * node:test, coverage.py, cargo llvm-cov) and Go's `-coverprofile`, which
 * counts statements per block: a Go function's coverage is its statements run
 * over its statements, as `go tool cover -func` reports it.
 *
 * Known limits (reports carry lines, not columns):
 *   - coverage.py derives a function's calls from its lines, so a one-line
 *     Python function that only got defined reads as called;
 *   - two functions on one line share a call record range; the smaller-first
 *     match can credit the wrong one (minified code, which the index skips).
 */

export interface FileCoverage {
  /** line → hit count; only instrumented lines appear. */
  lines: Map<number, number>;
  /** `line:block:branch` → the branch's line and how often it was taken. Keyed
   *  by identity so repeated and merged records combine exactly. */
  branches: Map<string, { line: number; taken: number }>;
  /** `start:end` of a function record → its line range and how often it was called. */
  calls: Map<string, { start: number; end: number; calls: number }>;
  /** Go block position → its first line, statement count and run count. */
  statements: Map<string, { line: number; stmts: number; count: number }>;
}

/** Report path as written (absolute, cwd-relative or module path) → coverage. */
export type CoverageReport = Map<string, FileCoverage>;

const emptyCoverage = (): FileCoverage => ({ lines: new Map(), branches: new Map(), calls: new Map(), statements: new Map() });

function fileEntry(report: CoverageReport, path: string): FileCoverage {
  let f = report.get(path);
  if (!f) report.set(path, f = emptyCoverage());
  return f;
}

const keepMax = <K>(m: Map<K, number>, k: K, n: number) => m.set(k, Math.max(m.get(k) ?? 0, n));

function keepMaxBy<V>(m: Map<string, V>, k: string, v: V, count: (v: V) => number): void {
  const had = m.get(k);
  if (!had || count(v) > count(had)) m.set(k, v);
}

/** Fold `from` into `into`, every record by its identity, keeping the highest
 *  count. Exact for reports from one tool; two tools number branches differently. */
export function mergeFileCoverage(into: FileCoverage, from: FileCoverage): void {
  for (const [l, h] of from.lines) keepMax(into.lines, l, h);
  for (const [k, c] of from.calls) keepMaxBy(into.calls, k, c, x => x.calls);
  for (const [k, b] of from.branches) keepMaxBy(into.branches, k, b, x => x.taken);
  for (const [k, b] of from.statements) keepMaxBy(into.statements, k, b, x => x.count);
}

export function parseLcov(text: string, report: CoverageReport = new Map()): CoverageReport {
  let current: FileCoverage | null = null;
  // FNDA names a function, FN gives its range. Names repeat in one file (two
  // classes' `constructor`), so the n-th FNDA of a name pairs with the n-th FN
  // of that name — tools list both in the same order. Resolved per record.
  let fns: Array<{ name: string; start: number; end: number }> = [];
  let fnda: Array<{ name: string; calls: number }> = [];
  const flush = () => {
    if (current) {
      const seen = new Map<string, number>();
      for (const { name, calls } of fnda) {
        const nth = seen.get(name) ?? 0;
        seen.set(name, nth + 1);
        const fn = fns.filter(f => f.name === name)[nth];
        if (fn) keepMaxBy(current.calls, `${fn.start}:${fn.end}`, { start: fn.start, end: fn.end, calls }, x => x.calls);
      }
    }
    current = null;
    fns = [];
    fnda = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) { flush(); current = fileEntry(report, line.slice(3)); continue; }
    if (line === 'end_of_record') { flush(); continue; }
    if (!current) continue;
    const colon = line.indexOf(':');
    const tag = line.slice(0, colon);
    const f = line.slice(colon + 1).split(',');
    if (tag === 'DA' && Number(f[0]) > 0) keepMax(current.lines, Number(f[0]), Number(f[1]) || 0);
    else if (tag === 'FN') {
      // `FN:<start>,<name>`, or `FN:<start>,<end>,<name>` (lcov 2, coverage.py).
      const withEnd = f.length >= 3 && /^\d+$/.test(f[1]);
      const start = Number(f[0]);
      fns.push({ start, end: withEnd ? Number(f[1]) : start, name: f.slice(withEnd ? 2 : 1).join(',') });
    } else if (tag === 'FNDA') fnda.push({ calls: Number(f[0]) || 0, name: f.slice(1).join(',') });
    else if (tag === 'BRDA') {
      const last = f[f.length - 1];
      const taken = last === '-' ? 0 : Number(last) || 0;
      // coverage.py writes the branch as text ("jump to line 18"); it may hold commas.
      keepMaxBy(current.branches, `${f[0]}:${f[1]}:${f.slice(2, -1).join(',')}`, { line: Number(f[0]), taken }, x => x.taken);
    }
  }
  flush();
  return report;
}

/** `mode: set` then `path/file.go:12.3,15.4 <statements> <count>` per block. cmd/cover
 *  gives every empty block a counter with no statements (`if x {}`, `func f() {}`). */
export function parseGoCoverProfile(text: string, report: CoverageReport = new Map()): CoverageReport {
  for (const raw of text.split('\n')) {
    const m = /^(.+):((\d+)\.\d+,\d+\.\d+) (\d+) (\d+)$/.exec(raw.trim());
    if (!m) continue;
    const f = fileEntry(report, m[1]);
    const [line, stmts, count] = [Number(m[3]), Number(m[4]), Number(m[5])];
    keepMaxBy(f.statements, m[2], { line, stmts, count }, x => x.count);
  }
  return report;
}

export function parseCoverage(text: string, report: CoverageReport = new Map()): CoverageReport {
  return /^mode: \w+/.test(text.trimStart()) ? parseGoCoverProfile(text, report) : parseLcov(text, report);
}

export interface MatchedCoverage {
  files: Map<string, FileCoverage>;
  /** Report paths inside dependency stores (node_modules, site-packages,
   *  ~/.cargo, the Go module cache …) — never project code. */
  external: number;
  /** Report paths that name no project file. */
  unmatched: number;
  /** Report paths that fit several project files equally well (`src/index.ts`
   *  in a monorepo) — dropped rather than guessed. */
  ambiguous: string[];
}

const DEPENDENCY_STORE = /(^|\/)(node_modules|site-packages|dist-packages|\.cargo\/(registry|git)|rustc|go\/pkg\/mod|vendor)\//;

/**
 * Map each path of ONE report onto a project file, in any language's layout:
 * an absolute path under `cwd` or a cwd-relative path as is; otherwise the
 * project file sharing the longest run of trailing path segments with it —
 *   absolute paths from elsewhere (CI checkouts): the whole project path must
 *     end it, since a dependency's `src/lib.rs` shares two segments with yours;
 *   relative and module paths (a report written inside one package, a Go
 *     module rooted in a subdirectory): at least two segments, or all of the
 *     shorter path.
 * A tie is ambiguous and dropped. Deferred: inferring one base directory per
 * report would settle most ties; build it when a real report first has any.
 */
export function matchCoverageFiles(report: CoverageReport, cwd: string, projectFiles: readonly string[]): MatchedCoverage {
  const root = cwd.replace(/\\/g, '/').replace(/\/$/, '');
  const known = new Set(projectFiles);
  const byName = new Map<string, string[][]>();
  for (const f of projectFiles) {
    const segs = f.split('/');
    const list = byName.get(segs[segs.length - 1]);
    if (list) list.push(segs); else byName.set(segs[segs.length - 1], [segs]);
  }
  const files = new Map<string, FileCoverage>();
  const ambiguous: string[] = [];
  let unmatched = 0;
  let external = 0;
  const merge = (file: string, cov: FileCoverage) => {
    const into = files.get(file);
    if (into) mergeFileCoverage(into, cov); else files.set(file, cov);
  };
  for (const [raw, cov] of report) {
    const p = raw.replace(/\\/g, '/');
    const underRoot = p.startsWith(`${root}/`) ? p.slice(root.length + 1) : null;
    const rel = underRoot ?? p.replace(/^\.\//, '');
    if (known.has(rel)) { merge(rel, cov); continue; }
    if (DEPENDENCY_STORE.test(rel)) { external++; continue; }
    const segs = rel.split('/').filter(Boolean);
    const absolute = underRoot === null && /^(\/|[a-z]:)/i.test(p);
    let best: string[][] = [];
    let bestShared = 0;
    for (const cand of byName.get(segs[segs.length - 1]) ?? []) {
      let shared = 0;
      while (shared < segs.length && shared < cand.length && segs[segs.length - 1 - shared] === cand[cand.length - 1 - shared]) shared++;
      const eligible = absolute ? shared === cand.length : shared >= 2 || shared === Math.min(segs.length, cand.length);
      if (!eligible || shared < bestShared) continue;
      if (shared > bestShared) { best = []; bestShared = shared; }
      best.push(cand);
    }
    if (best.length === 1) merge(best[0].join('/'), cov);
    else if (best.length > 1) ambiguous.push(raw);
    else unmatched++;
  }
  return { files, external, unmatched, ambiguous: ambiguous.sort() };
}

export interface CrapTarget {
  qualifiedName: string;
  kind: string;
  startLine: number;
  endLine: number;
  declLine: number;
  complexity?: number;
  /** Line the body's content starts on (from the index; codeMap/bodyStart.ts). */
  bodyLine?: number;
}

export interface FunctionCrap {
  qualifiedName: string;
  startLine: number;
  endLine: number;
  declLine: number;
  complexity: number;
  /** Percent, 0–100; null when the report says nothing about the function. */
  coverage: number | null;
  /** `calls`: decided by the call record alone — never called (0), or called
   *  with no line or branch in its body to measure (100). */
  basis: 'calls' | 'statements' | 'branches' | 'lines' | null;
  /** Null exactly when coverage is null. */
  crap: number | null;
}

export function crapScore(complexity: number, coverage: number): number {
  return complexity * complexity * (1 - coverage) ** 3 + complexity;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Score every function / method of one file that has a complexity. */
export function functionCrap(symbols: readonly CrapTarget[], coverage: FileCoverage | undefined): FunctionCrap[] {
  const fns = symbols.filter(s => (s.kind === 'function' || s.kind === 'method') && s.complexity !== undefined);
  const ownerOf = (line: number) => {
    let best: CrapTarget | null = null;
    for (const s of fns) if (s.startLine <= line && line <= s.endLine && (!best || s.endLine - s.startLine < best.endLine - best.startLine)) best = s;
    return best;
  };
  /** The function whose body holds `line`: after its declaration line, or anywhere in a one-liner. */
  const bodyOf = (line: number) => {
    const s = ownerOf(line);
    return s && (line > s.declLine || s.endLine === s.declLine) ? s : null;
  };
  const tally = new Map<CrapTarget, { lines: number; hit: number; branches: number; taken: number; stmts: number; run: number; empty: number; emptyRun: number }>();
  const of = (s: CrapTarget) => {
    let t = tally.get(s);
    if (!t) tally.set(s, t = { lines: 0, hit: 0, branches: 0, taken: 0, stmts: 0, run: 0, empty: 0, emptyRun: 0 });
    return t;
  };
  // Go blocks only run when the function does; a block belongs to the function
  // holding its start. Empty blocks weigh nothing — they decide only for a
  // function with no statements at all (an empty body: did it run?).
  for (const b of coverage?.statements.values() ?? []) {
    const s = ownerOf(b.line);
    if (!s) continue;
    const t = of(s);
    if (b.stmts > 0) { t.stmts += b.stmts; if (b.count > 0) t.run += b.stmts; }
    else { t.empty++; if (b.count > 0) t.emptyRun++; }
  }
  for (const [line, hits] of coverage?.lines ?? []) {
    const s = bodyOf(line);
    if (s) { const t = of(s); t.lines++; if (hits > 0) t.hit++; }
  }
  for (const b of coverage?.branches.values() ?? []) {
    const owner = ownerOf(b.line);
    const s = bodyOf(b.line) ?? (owner && b.line === owner.declLine && owner.bodyLine === owner.declLine ? owner : null);
    if (s) { const t = of(s); t.branches++; if (b.taken > 0) t.taken++; }
  }
  // A function record belongs to the smallest function containing its whole range.
  const calls = new Map<CrapTarget, number>();
  for (const r of coverage?.calls.values() ?? []) {
    let best: CrapTarget | null = null;
    for (const s of fns) if (s.startLine <= r.start && r.end <= s.endLine && (!best || s.endLine - s.startLine < best.endLine - best.startLine)) best = s;
    if (best) calls.set(best, Math.max(calls.get(best) ?? 0, r.calls));
  }
  return fns.map(s => {
    const cc = s.complexity!;
    const base = { qualifiedName: s.qualifiedName, startLine: s.startLine, endLine: s.endLine, declLine: s.declLine, complexity: cc };
    if (calls.get(s) === 0) return { ...base, coverage: 0, basis: 'calls' as const, crap: round1(crapScore(cc, 0)) };
    const t = tally.get(s);
    if (t && t.stmts === 0 && t.empty > 0 && t.branches === 0 && t.lines === 0) {
      const ran = t.emptyRun > 0 ? 1 : 0;
      return { ...base, coverage: ran * 100, basis: 'statements' as const, crap: round1(crapScore(cc, ran)) };
    }
    if (!t || (t.branches === 0 && t.lines === 0 && t.stmts === 0)) {
      // Called, with nothing in its body to measure (an empty function): fully run.
      if ((calls.get(s) ?? 0) > 0) return { ...base, coverage: 100, basis: 'calls' as const, crap: round1(crapScore(cc, 1)) };
      return { ...base, coverage: null, basis: null, crap: null };
    }
    const [basis, ratio] = t.stmts > 0 ? ['statements' as const, t.run / t.stmts]
      : t.branches > 0 ? ['branches' as const, t.taken / t.branches] : ['lines' as const, t.hit / t.lines];
    return { ...base, coverage: round1(ratio * 100), basis, crap: round1(crapScore(cc, ratio)) };
  });
}
