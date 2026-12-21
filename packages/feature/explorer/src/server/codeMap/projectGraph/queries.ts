/**
 * Read-only projections of a built `CodeIndex` — the views the route
 * handlers serve:
 *   - `fileFunctionsFromIndex` → focal file's functions + call edges (Code Map).
 *   - `fileDetailFromIndex`    → one file's symbol tree (drawer payload).
 *   - `searchIndex`            → categorized hits (search endpoint).
 *   - `callersFromIndex` / `calleesFromIndex` / `impactFromIndex`
 *                              → the relation endpoints.
 *
 * Pure functions of the index: no IO, no cache, no build.
 */

import type {
  CrossFileCallEdge,
  ExternalCallEdge,
  FileDetailResponse,
  FileFunctionsResponse,
  FunctionNode,
  IntraCallEdge,
  LiteralHit,
  MethodCallEdge,
  SearchHit,
  SearchResponse,
} from '../../../contract/codeGraph';
import type { ExtractedSymbol } from '../../../common/syntax/types';
import { isFunctionLike } from '../../../common/syntax/types';
import type { TestScope } from './testScope';
import { SearchTopK } from './searchRanking';
import type { CodeIndex, IndexedFile, IndexedLiteral, IndexedSymbol } from './indexModel';
import { tupleKey } from '../../../common/syntax/tupleKey';

// ============================================================================
// Projections
// ============================================================================

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

function toFunctionNode(s: IndexedSymbol): FunctionNode {
  return {
    filePath: s.filePath,
    qualifiedName: s.qualifiedName,
    name: s.name,
    kind: s.kind,
    startLine: s.startLine,
    endLine: s.endLine,
    declLine: s.declLine,
    params: s.params,
  };
}

/** Roll a (possibly nested) qualifiedName up to its top-level container.
 *
 *  `qualifiedName` follows `parent>child>grandchild` shape, so the
 *  top-level is everything before the first `>`. Used to translate
 *  call-graph edges that target/originate from class methods (e.g.
 *  `ClassFoo>render`) onto the top-level block we actually render
 *  on the canvas (the class itself). */
function topLevelQname(qname: string): string {
  const i = qname.indexOf('>');
  return i >= 0 ? qname.slice(0, i) : qname;
}

/**
 * Drop consecutive duplicates from an ASCENDING-sorted array. Used to
 * collapse identical line numbers that arise when rolled-up siblings
 * happen to call the same callee on the same source line (rare but
 * possible — e.g. an expression-position call inside a chained
 * statement counted twice by the AST walker).
 */
function dedupAsc(sorted: number[]): number[] {
  if (sorted.length < 2) return sorted;
  const out: number[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1]) out.push(sorted[i]);
  }
  return out;
}

/** File-mode projection: every TOP-LEVEL symbol in the focal file
 *  (functions, classes, methods-without-class — wait, ALL top-level
 *  kinds: functions, classes, interfaces, types, enums, exported
 *  consts, etc.), plus three layers of edges for architecture review:
 *
 *    - `intraCalls`     — call relationships within the focal file.
 *    - `upstreamCalls`  — functions in OTHER files that call into the
 *                         focal file (left column on canvas).
 *    - `downstreamCalls`— functions in OTHER files that the focal
 *                         file's functions call (right column).
 *
 *  We render top-level only because a class's source range already
 *  contains its methods — emitting both would duplicate code on the
 *  canvas. Call edges that originate from / target a method are rolled
 *  up to the containing top-level (class) before being emitted, so the
 *  block on the canvas remains the right edge endpoint.
 *
 *  Each cross-file edge carries both endpoints (external function +
 *  the focal-file top-level qname it connects to) so the client can
 *  route edges precisely without a second look-up. */
export function fileFunctionsFromIndex(
  index: CodeIndex,
  filePath: string,
): FileFunctionsResponse | null {
  const file = index.files.get(filePath);
  if (!file) return null;

  // Top-level symbols: their qualifiedName has no `>` separator.
  // `flatSymbols` includes nested children too (class methods, etc.);
  // keeping only top-level avoids redundant blocks since the parent's
  // source range already contains them.
  const functions = file.flatSymbols
    .filter((s) => !s.qualifiedName.includes('>'))
    .map(toFunctionNode)
    .sort((a, b) => a.startLine - b.startLine);
  const fnQnames = new Set(functions.map((f) => f.qualifiedName));

  // Intra-file call edges: roll caller / callee qnames up to top-level
  // (so a method-to-method call inside the same class lands on the
  // class block on both ends and gets dropped as a self-loop, while a
  // method-to-helper call lands on the class → helper block).
  // Lines per (from, to) pair are merged across rolled-up siblings so
  // a class with three methods all calling the same helper still shows
  // every call site on the resulting class → helper edge.
  const intraByKey = new Map<string, IntraCallEdge>();
  const intraCalls: IntraCallEdge[] = [];
  for (const c of file.intraCalls) {
    const from = topLevelQname(c.from);
    const to = topLevelQname(c.to);
    if (from === to) continue;
    if (!fnQnames.has(from) || !fnQnames.has(to)) continue;
    const key = tupleKey(from, to);
    const existing = intraByKey.get(key);
    if (existing) {
      for (const line of c.lines) existing.lines.push(line);
    } else {
      const edge: IntraCallEdge = { from, to, lines: c.lines.slice() };
      intraByKey.set(key, edge);
      intraCalls.push(edge);
    }
  }
  // Re-sort merged lines and drop duplicates that may arise when two
  // rolled-up siblings hit the same line (rare, but possible with
  // expression-position calls).
  for (const e of intraCalls) {
    e.lines.sort((a, b) => a - b);
    e.lines = dedupAsc(e.lines);
  }

  // Walk every focal-file function's outgoing/incoming calls, partition
  // by source file. We dedupe by (externalFile, externalQname,
  // focalTopLevelQname) so multiple methods of the same class hitting
  // the same external all collapse onto one edge anchored at the class.
  // External endpoints are NOT rolled up — the pin label on the chip
  // edge should still say "render" rather than "MyClass" so users can
  // see exactly which member they're talking to.
  // Same Map-of-edges trick as the resolution step: if two rolled-up
  // sibling methods call the same external from different lines, we
  // collapse them onto a single chip-level edge but merge lines so the
  // client can render every call site (or at least anchor to the first).
  const downstream: CrossFileCallEdge[] = [];
  const downByKey = new Map<string, CrossFileCallEdge>();
  for (const c of file.outgoingCalls) {
    const focalQname = topLevelQname(c.from);
    if (!fnQnames.has(focalQname)) continue;
    if (c.to.filePath === file.path) continue; // not actually cross-file
    const targetFile = index.files.get(c.to.filePath);
    if (!targetFile) continue;
    const sym = targetFile.symbolsByQname.get(c.to.qualifiedName);
    if (!sym || !isFunctionLike(sym)) continue;
    const key = tupleKey(sym.filePath, sym.qualifiedName, focalQname);
    const existing = downByKey.get(key);
    if (existing) {
      for (const line of c.lines) existing.lines.push(line);
    } else {
      const edge: CrossFileCallEdge = {
        external: toFunctionNode(sym),
        focalQname,
        lines: c.lines.slice(),
      };
      downByKey.set(key, edge);
      downstream.push(edge);
    }
  }

  const upstream: CrossFileCallEdge[] = [];
  const upByKey = new Map<string, CrossFileCallEdge>();
  for (const c of file.incomingCalls) {
    const focalQname = topLevelQname(c.to);
    if (!fnQnames.has(focalQname)) continue;
    if (c.from.filePath === file.path) continue; // not actually cross-file
    const sourceFile = index.files.get(c.from.filePath);
    if (!sourceFile) continue;
    const sym = sourceFile.symbolsByQname.get(c.from.qualifiedName);
    if (!sym || !isFunctionLike(sym)) continue;
    const key = tupleKey(sym.filePath, sym.qualifiedName, focalQname);
    const existing = upByKey.get(key);
    if (existing) {
      for (const line of c.lines) existing.lines.push(line);
    } else {
      const edge: CrossFileCallEdge = {
        external: toFunctionNode(sym),
        focalQname,
        lines: c.lines.slice(),
      };
      upByKey.set(key, edge);
      upstream.push(edge);
    }
  }
  for (const e of downstream) {
    e.lines.sort((a, b) => a - b);
    e.lines = dedupAsc(e.lines);
  }
  for (const e of upstream) {
    e.lines.sort((a, b) => a - b);
    e.lines = dedupAsc(e.lines);
  }

  // External calls projection — same Map-of-edges roll-up as cross-file
  // edges. Dedup key is (focalTopLevel, packageSpec, importedName); the
  // file-level edge already has merged lines, but rolling up to the
  // top-level qname can collapse two methods of the same class onto
  // a single chip-level edge.
  const external: ExternalCallEdge[] = [];
  const extByKey = new Map<string, ExternalCallEdge>();
  for (const c of file.externalCalls) {
    const focalQname = topLevelQname(c.from);
    if (!fnQnames.has(focalQname)) continue;
    const key = tupleKey(focalQname, c.packageSpec, c.importedName);
    const existing = extByKey.get(key);
    if (existing) {
      for (const line of c.lines) existing.lines.push(line);
    } else {
      const edge: ExternalCallEdge = {
        external: { name: c.importedName, packageSpec: c.packageSpec },
        focalQname,
        lines: c.lines.slice(),
      };
      extByKey.set(key, edge);
      external.push(edge);
    }
  }
  for (const e of external) {
    e.lines.sort((a, b) => a - b);
    e.lines = dedupAsc(e.lines);
  }

  // Method-call fallback projection — same Map-of-edges roll-up as
  // the others. Dedup key is (focal, receiverName, methodName); it's
  // important to dedup at top-level focal here too because two
  // sibling methods of the same class might both call
  // `config.always_log_endpoints.includes(...)` — those collapse onto
  // a single chip-level METHOD pin anchored at the class.
  const methodCalls: MethodCallEdge[] = [];
  const mthByKey = new Map<string, MethodCallEdge>();
  for (const c of file.methodCalls) {
    const focalQname = topLevelQname(c.from);
    if (!fnQnames.has(focalQname)) continue;
    const key = tupleKey(focalQname, c.receiverName, c.methodName);
    const existing = mthByKey.get(key);
    if (existing) {
      for (const line of c.lines) existing.lines.push(line);
    } else {
      const edge: MethodCallEdge = {
        focalQname,
        receiverName: c.receiverName,
        methodName: c.methodName,
        receiverFilePath: c.receiverFilePath,
        lines: c.lines.slice(),
      };
      mthByKey.set(key, edge);
      methodCalls.push(edge);
    }
  }
  for (const e of methodCalls) {
    e.lines.sort((a, b) => a - b);
    e.lines = dedupAsc(e.lines);
  }

  // Stable order: by file path, then qualifiedName. Keeps the canvas
  // deterministic across refreshes / re-renders.
  const sortByPathQname = (a: CrossFileCallEdge, b: CrossFileCallEdge) =>
    a.external.filePath.localeCompare(b.external.filePath) ||
    a.external.qualifiedName.localeCompare(b.external.qualifiedName);
  upstream.sort(sortByPathQname);
  downstream.sort(sortByPathQname);
  external.sort(
    (a, b) =>
      a.external.packageSpec.localeCompare(b.external.packageSpec) ||
      a.external.name.localeCompare(b.external.name),
  );
  methodCalls.sort(
    (a, b) =>
      a.receiverName.localeCompare(b.receiverName) ||
      a.methodName.localeCompare(b.methodName),
  );

  return {
    filePath: file.path,
    language: file.language,
    fileCount: index.files.size,
    mtimeMs: file.mtime,
    functions,
    intraCalls,
    externalCalls: external,
    methodCalls,
    upstreamCalls: upstream,
    downstreamCalls: downstream,
  };
}


/** Drawer payload — one file's symbol tree. */
/** Recursively drop synthetic `kind: 'unknown'` nodes (filler blocks +
 *  imports header) from a symbol tree. These exist only for the chip-view
 *  UI's "every line lives in some block" promise; for API consumers (AI,
 *  Cmd+K palette, scripts) they're noise. The chip view uses
 *  `fileFunctionsFromIndex` which already filters via `isFunctionLike`, so
 *  trimming here doesn't affect the canvas. */
function stripSyntheticBlocks(syms: ExtractedSymbol[]): ExtractedSymbol[] {
  const out: ExtractedSymbol[] = [];
  for (const s of syms) {
    if (s.kind === 'unknown') continue;
    out.push({ ...s, children: stripSyntheticBlocks(s.children) });
  }
  return out;
}

export function fileDetailFromIndex(
  index: CodeIndex,
  filePath: string,
): FileDetailResponse | null {
  const file = index.files.get(filePath);
  if (!file) return null;
  return {
    filePath: file.path,
    language: file.language,
    symbols: stripSyntheticBlocks(file.symbolsTree),
  };
}

/**
 * Collapse case + word separators so naming-style variants of the same
 * concept all hash to one string:
 *
 *   user_profile   → userprofile
 *   userProfile    → userprofile
 *   user-profile   → userprofile
 *   USER_PROFILE   → userprofile
 *   User.Profile   → userprofile
 *
 * Why: the AI agent (and humans) freely mix snake / camel / kebab when
 * referring to the same concept — a snake_case name in the public API
 * surface (tool name, config key, event name) is commonly the camelCase
 * identifier in source. Without normalization, querying with the form
 * the user happens to remember returns zero hits, forcing trial-and-
 * error. Run on BOTH the query and the indexed name so any variant
 * collides on any other.
 *
 * Keeps `.` collapsed too so `task.created` matches `taskCreated` and
 * vice versa — same trade-off as the others. Digits pass through
 * untouched (`v2.api` → `v2api`).
 */
function normalizeForSearch(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // Skip the four separators we treat as equivalent to camel-case
    // word boundaries: `_`, `-`, `.`, space.
    if (c === 0x5f || c === 0x2d || c === 0x2e || c === 0x20) continue;
    // ASCII upper → lower. Non-ASCII (CJK / Latin extended) passes
    // through; they don't have case-mixing styles that need folding.
    out += c >= 0x41 && c <= 0x5a ? String.fromCharCode(c + 32) : s[i];
  }
  return out;
}

/** Options for `searchIndex`. All optional, backward-compatible defaults. */
/** The deepest a search page may reach (offset + limit) per category. */
export const MAX_SEARCH_WINDOW = 5000;

export interface SearchIndexOptions {
  /** Normalized project-relative directory, including descendants. */
  directory?: string;
  /** Skip the best `offset` hits per category (paging; see MAX_SEARCH_WINDOW). */
  offset?: number;
  /** Drops test files; only files that would have produced a hit are counted. */
  tests?: TestScope;
  /** When true, also walk `IndexedFile.literals` and surface matches in
   *  `SearchResponse.literals`. Off by default to keep responses small
   *  for the common case (Cmd+K palette, which only cares about
   *  identifiers). The AI-facing search route flips this to true when
   *  the caller passes `?includeLiterals=true`. */
  includeLiterals?: boolean;
}

interface RankedSearchCandidate<T> {
  rank: number;
  filePath: string;
  qname: string;
  line: number;
  value: T;
}

const compareSearchCandidates = (a: RankedSearchCandidate<unknown>, b: RankedSearchCandidate<unknown>) =>
  a.rank - b.rank || a.filePath.localeCompare(b.filePath) || a.qname.localeCompare(b.qname) || a.line - b.line;

/** Raw exact, normalized exact, normalized prefix, then normalized substring. */
function searchRank(name: string, query: string, normalizedQuery: string): number {
  if (name === query) return 0;
  const normalized = normalizeForSearch(name);
  if (normalized === normalizedQuery) return 1;
  if (normalized.startsWith(normalizedQuery)) return 2;
  return normalized.includes(normalizedQuery) ? 3 : -1;
}

/**
 * Cmd+K palette search (also the backbone of the AI-facing
 * `/api/projectGraph/search` endpoint). Substring match against a
 * separator/case-normalized form so `user_profile`, `userProfile`,
 * `user-profile` etc. all collide on the same query. Every eligible file
 * is examined; bounded heaps retain only the best `limit` per category.
 * Exact matches cannot be displaced by earlier substring matches.
 *
 * When `opts.includeLiterals` is set, also matches against
 * `IndexedFile.literals` (identifier-shaped string literals harvested
 * at index time) — covers tool names / event names / config keys that
 * never appear as identifiers and would otherwise return zero hits.
 */
export function searchIndex(
  index: CodeIndex,
  query: string,
  limit: number,
  opts: SearchIndexOptions = {},
): SearchResponse {
  const qRaw = query.trim();
  if (!qRaw) {
    return opts.includeLiterals
      ? { files: [], symbols: [], literals: [] }
      : { files: [], symbols: [] };
  }
  const q = normalizeForSearch(qRaw);
  if (!q) return opts.includeLiterals ? { files: [], symbols: [], literals: [] } : { files: [], symbols: [] };
  const pageSize = Math.min(500, Math.max(0, Math.floor(limit) || 0));
  const offset = Math.min(Math.max(0, Math.floor(opts.offset ?? 0)), Math.max(0, MAX_SEARCH_WINDOW - pageSize));
  // Keep the best offset + limit, then drop the first offset: a stable page,
  // since candidates compare by rank, then path, qname and line.
  const cap = offset + pageSize;
  const fileMatches = new SearchTopK<RankedSearchCandidate<IndexedFile>>(cap, compareSearchCandidates);
  const symbolMatches = new SearchTopK<RankedSearchCandidate<IndexedSymbol>>(cap, compareSearchCandidates);
  const literalMatches = new SearchTopK<RankedSearchCandidate<IndexedLiteral>>(cap, compareSearchCandidates);
  const totals = { files: 0, symbols: 0, literals: 0 };

  for (const f of index.files.values()) {
    if (opts.directory && !f.path.startsWith(`${opts.directory}/`)) continue;
    const hits: Array<() => void> = [];
    const pathRank = searchRank(f.path, qRaw, q);
    if (pathRank >= 0) {
      const nameRank = searchRank(basename(f.path), qRaw, q);
      hits.push(() => { totals.files++; fileMatches.add({ rank: nameRank >= 0 ? Math.min(nameRank, pathRank) : pathRank,
        filePath: f.path, qname: '', line: 0, value: f }); });
    }
    for (const s of f.flatSymbols) {
      // Synthetic blocks exist only to cover source lines in the chip view.
      if (s.kind === 'unknown') continue;
      const rank = searchRank(s.name, qRaw, q);
      if (rank >= 0) hits.push(() => { totals.symbols++; symbolMatches.add({ rank, filePath: f.path, qname: s.qualifiedName, line: s.declLine, value: s }); });
    }
    if (opts.includeLiterals) {
      for (const lit of f.literals) {
        const rank = searchRank(lit.value, qRaw, q);
        if (rank >= 0) hits.push(() => { totals.literals++; literalMatches.add({ rank, filePath: f.path, qname: lit.value, line: lit.line, value: lit }); });
      }
    }
    // Ask only for files with a hit, so `filtered` counts tests that would have matched.
    if (!hits.length || opts.tests?.skip(f.path)) continue;
    for (const add of hits) add();
  }
  const files: SearchHit[] = fileMatches.sorted().slice(offset).map(({ value: f }) => ({
    type: 'file', label: basename(f.path), hint: f.path, target: { filePath: f.path },
  }));
  const symbols: SearchHit[] = symbolMatches.sorted().slice(offset).map(({ value: s }) => ({
    type: 'symbol', label: s.name, hint: `${s.kind} · ${s.filePath}`,
    target: toFunctionNode(s),
  }));
  if (!opts.includeLiterals) return { files, symbols, totals: { files: totals.files, symbols: totals.symbols } };
  const literals: LiteralHit[] = literalMatches.sorted().slice(offset).map(({ filePath, value: lit }) => ({
    type: 'literal', value: lit.value, filePath, line: lit.line,
    ...(lit.enclosingQname ? { enclosingSymbol: lit.enclosingQname } : {}),
  }));
  return { files, symbols, literals, totals };
}

// ============================================================================
// /cg projections — language-model facing endpoints (callers / callees / impact)
//
// These power the `/cg` slash command. They return COORDINATES ONLY (file +
// line range + qname + kind + params), never source text. The caller (AI in
// chat) uses Read with offset=startLine, limit=endLine-startLine to fetch
// source precisely. That separation of concerns is what keeps the chat
// session's context budget bounded — see slashCommands.ts:cg for the prompt
// that enforces this discipline on the AI side.
// ============================================================================

/** Caller entry — a symbol that calls the target, plus the call site lines. */
export interface CodeGraphCaller {
  /** The calling symbol (a function / method / class). */
  caller: FunctionNode;
  /** 1-based line numbers in the caller's file where the call occurs. */
  callLines: number[];
}

/** Callee entry — a symbol that the source calls, plus the call site lines. */
export interface CodeGraphCallee {
  /** The called symbol. */
  callee: FunctionNode;
  /** 1-based line numbers in the SOURCE's file where the call occurs. */
  callLines: number[];
}

export interface CodeGraphCallersResponse {
  qname: string;
  /** Null when missing or ambiguous. Ambiguity requires an explicit filePath. */
  target: FunctionNode | null;
  callers: CodeGraphCaller[];
  /** When qname matches symbols in multiple files, all matching file paths.
   *  Absent when there's only one match. */
  ambiguousIn?: string[];
}

export interface CodeGraphCalleesResponse {
  qname: string;
  /** The symbol the callees belong to. Named `target` — like every other
   *  endpoint — rather than the old `source`: the direction of the edge is
   *  already carried by the endpoint name, so a second vocabulary for the
   *  same slot only cost consumers a special case. */
  target: FunctionNode | null;
  callees: CodeGraphCallee[];
  ambiguousIn?: string[];
}

/** One node in the impact tree. The graph is a transitive closure over the
 *  callers relation (who calls X, then who calls them, …). depth=0 is the
 *  target itself; deeper levels are callers-of-callers. */
export interface CodeGraphImpactNode {
  symbol: FunctionNode;
  /** Distance from the target. 0 = target itself; 1 = direct caller; etc. */
  depth: number;
}

export interface CodeGraphImpactResponse {
  qname: string;
  target: FunctionNode | null;
  /** Depth-limited BFS frontier. Empty when target doesn't resolve. */
  nodes: CodeGraphImpactNode[];
  /** True when the BFS hit the depth limit and there were more callers
   *  beyond. Caller can re-request with higher `depth` for full coverage. */
  truncated: boolean;
  ambiguousIn?: string[];
}

/** Locate all symbols that match `qname`, optionally restricted to `filePath`.
 *  qname is the source-stable id from extractSymbols (`Parent>Child` shape). */
export function findTargetFiles(
  index: CodeIndex,
  qname: string,
  filePath?: string,
): IndexedFile[] {
  if (filePath) {
    const f = index.files.get(filePath);
    return f && f.symbolsByQname.has(qname) ? [f] : [];
  }
  const out: IndexedFile[] = [];
  for (const f of index.files.values()) {
    if (f.symbolsByQname.has(qname)) out.push(f);
  }
  return out;
}

/** Who calls this symbol — both intra-file (within the same file) and
 *  cross-file (via incomingCalls inverted from other files' outgoing). */
export function callersFromIndex(
  index: CodeIndex,
  qname: string,
  filePath?: string,
): CodeGraphCallersResponse {
  const targetFiles = findTargetFiles(index, qname, filePath);
  if (targetFiles.length > 1) {
    return { qname, target: null, callers: [], ambiguousIn: targetFiles.map(f => f.path).sort() };
  }
  if (targetFiles.length === 0) {
    return { qname, target: null, callers: [] };
  }

  const callers: CodeGraphCaller[] = [];
  // Dedup key: (callerFile, callerQname), with merged callLines.
  const byKey = new Map<string, CodeGraphCaller>();

  for (const tf of targetFiles) {
    // Intra-file: tf.intraCalls where to === qname
    for (const c of tf.intraCalls) {
      if (c.to !== qname) continue;
      const callerSym = tf.symbolsByQname.get(c.from);
      if (!callerSym) continue;
      const key = tupleKey(tf.path, c.from);
      const existing = byKey.get(key);
      if (existing) {
        for (const ln of c.lines) existing.callLines.push(ln);
      } else {
        const entry: CodeGraphCaller = {
          caller: toFunctionNode(callerSym),
          callLines: c.lines.slice(),
        };
        byKey.set(key, entry);
        callers.push(entry);
      }
    }
    // Cross-file: tf.incomingCalls (inverted from other files' outgoing)
    for (const c of tf.incomingCalls) {
      if (c.to !== qname) continue;
      const callerFile = index.files.get(c.from.filePath);
      const callerSym = callerFile?.symbolsByQname.get(c.from.qualifiedName);
      if (!callerSym) continue;
      const key = tupleKey(c.from.filePath, c.from.qualifiedName);
      const existing = byKey.get(key);
      if (existing) {
        for (const ln of c.lines) existing.callLines.push(ln);
      } else {
        const entry: CodeGraphCaller = {
          caller: toFunctionNode(callerSym),
          callLines: c.lines.slice(),
        };
        byKey.set(key, entry);
        callers.push(entry);
      }
    }
  }
  // Sort each entry's lines and the overall list for determinism.
  for (const e of callers) {
    e.callLines.sort((a, b) => a - b);
    e.callLines = dedupAsc(e.callLines);
  }
  callers.sort(
    (a, b) =>
      a.caller.filePath.localeCompare(b.caller.filePath) ||
      a.caller.qualifiedName.localeCompare(b.caller.qualifiedName),
  );

  const target = toFunctionNode(targetFiles[0].symbolsByQname.get(qname)!);
  return { qname, target, callers };
}

/** What this symbol calls — both intra-file and cross-file outgoing. */
export function calleesFromIndex(
  index: CodeIndex,
  qname: string,
  filePath?: string,
): CodeGraphCalleesResponse {
  const sourceFiles = findTargetFiles(index, qname, filePath);
  if (sourceFiles.length > 1) {
    return { qname, target: null, callees: [], ambiguousIn: sourceFiles.map(f => f.path).sort() };
  }
  if (sourceFiles.length === 0) {
    return { qname, target: null, callees: [] };
  }

  const callees: CodeGraphCallee[] = [];
  const byKey = new Map<string, CodeGraphCallee>();

  for (const sf of sourceFiles) {
    // Intra-file: sf.intraCalls where from === qname
    for (const c of sf.intraCalls) {
      if (c.from !== qname) continue;
      const calleeSym = sf.symbolsByQname.get(c.to);
      if (!calleeSym) continue;
      const key = tupleKey(sf.path, c.to);
      const existing = byKey.get(key);
      if (existing) {
        for (const ln of c.lines) existing.callLines.push(ln);
      } else {
        const entry: CodeGraphCallee = {
          callee: toFunctionNode(calleeSym),
          callLines: c.lines.slice(),
        };
        byKey.set(key, entry);
        callees.push(entry);
      }
    }
    // Cross-file: sf.outgoingCalls where from === qname
    for (const c of sf.outgoingCalls) {
      if (c.from !== qname) continue;
      const calleeFile = index.files.get(c.to.filePath);
      const calleeSym = calleeFile?.symbolsByQname.get(c.to.qualifiedName);
      if (!calleeSym) continue;
      const key = tupleKey(c.to.filePath, c.to.qualifiedName);
      const existing = byKey.get(key);
      if (existing) {
        for (const ln of c.lines) existing.callLines.push(ln);
      } else {
        const entry: CodeGraphCallee = {
          callee: toFunctionNode(calleeSym),
          callLines: c.lines.slice(),
        };
        byKey.set(key, entry);
        callees.push(entry);
      }
    }
  }
  for (const e of callees) {
    e.callLines.sort((a, b) => a - b);
    e.callLines = dedupAsc(e.callLines);
  }
  callees.sort(
    (a, b) =>
      a.callee.filePath.localeCompare(b.callee.filePath) ||
      a.callee.qualifiedName.localeCompare(b.callee.qualifiedName),
  );

  const source = toFunctionNode(sourceFiles[0].symbolsByQname.get(qname)!);
  return { qname, target: source, callees };
}

/** Impact radius — BFS over the callers relation. Returns all symbols that
 *  transitively call the target, up to `depth` hops. Used for "if I change X,
 *  what should I re-test?" style queries. Soft node cap prevents runaway
 *  blow-ups on heavily-called utility symbols. */
const IMPACT_NODE_CAP = 500;

export function impactFromIndex(
  index: CodeIndex,
  qname: string,
  depth: number,
  filePath?: string,
): CodeGraphImpactResponse {
  const targetFiles = findTargetFiles(index, qname, filePath);
  if (targetFiles.length > 1) {
    return { qname, target: null, nodes: [], truncated: false, ambiguousIn: targetFiles.map(f => f.path).sort() };
  }
  if (targetFiles.length === 0) {
    return { qname, target: null, nodes: [], truncated: false };
  }

  const safeDepth = Math.min(Math.max(depth, 1), 5);
  const target = toFunctionNode(targetFiles[0].symbolsByQname.get(qname)!);

  // BFS frontier. Key = tupleKey(filePath, qname) so same-named symbols in
  // different files stay distinct. The depth=0 seed identifies the target
  // and does not count against IMPACT_NODE_CAP.
  type Seed = { filePath: string; qname: string };
  const seeds: Seed[] = targetFiles.map((f) => ({
    filePath: f.path,
    qname,
  }));
  const visited = new Set<string>(seeds.map((s) => tupleKey(s.filePath, s.qname)));
  const nodes: CodeGraphImpactNode[] = seeds.map((s) => {
    const sym = index.files.get(s.filePath)!.symbolsByQname.get(s.qname)!;
    return { symbol: toFunctionNode(sym), depth: 0 };
  });

  let frontier: Seed[] = seeds.slice();
  let truncated = false;

  for (let d = 1; d <= safeDepth; d++) {
    const next: Seed[] = [];
    for (const cur of frontier) {
      const curFile = index.files.get(cur.filePath);
      if (!curFile) continue;

      // Each caller of `cur.qname` becomes a candidate next-level node.
      // We reuse the single-symbol logic from callersFromIndex but flatten —
      // calling callersFromIndex per node would re-scan all targetFiles for
      // each, wasting work.
      for (const c of curFile.intraCalls) {
        if (c.to !== cur.qname) continue;
        const callerSym = curFile.symbolsByQname.get(c.from);
        if (!callerSym) continue;
        const key = tupleKey(curFile.path, c.from);
        if (visited.has(key)) continue;
        visited.add(key);
        nodes.push({ symbol: toFunctionNode(callerSym), depth: d });
        next.push({ filePath: curFile.path, qname: c.from });
        if (nodes.length >= IMPACT_NODE_CAP) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
      for (const c of curFile.incomingCalls) {
        if (c.to !== cur.qname) continue;
        const callerFile = index.files.get(c.from.filePath);
        const callerSym = callerFile?.symbolsByQname.get(
          c.from.qualifiedName,
        );
        if (!callerSym) continue;
        const key = tupleKey(c.from.filePath, c.from.qualifiedName);
        if (visited.has(key)) continue;
        visited.add(key);
        nodes.push({ symbol: toFunctionNode(callerSym), depth: d });
        next.push({
          filePath: c.from.filePath,
          qname: c.from.qualifiedName,
        });
        if (nodes.length >= IMPACT_NODE_CAP) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }
    if (truncated || next.length === 0) break;
    frontier = next;
  }

  // Stable order: depth ascending, then path/qname for determinism.
  nodes.sort(
    (a, b) =>
      a.depth - b.depth ||
      a.symbol.filePath.localeCompare(b.symbol.filePath) ||
      a.symbol.qualifiedName.localeCompare(b.symbol.qualifiedName),
  );

  return { qname, target, nodes, truncated };
}
