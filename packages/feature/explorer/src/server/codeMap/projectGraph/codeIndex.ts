/**
 * Project-wide code index — single source of truth for the Code Map.
 *
 * Builds once per cwd, caches in memory. The index holds:
 *   - Each source file's symbol tree (functions / classes / methods …),
 *     used by Code Map node rendering and by the function drawer.
 *   - Each file's resolved import set (file-level edges, kept for
 *     potential future use even though the current Code Map view
 *     doesn't render them).
 *   - Each file's call graph data:
 *       * `intraCalls` — local function-to-function calls (caller and
 *         callee are both qualified names within the same file).
 *       * `outgoingCalls` — calls leaving this file. The target is a
 *         (filePath, qualifiedName) address.
 *       * `incomingCalls` — calls entering this file. Inverted from
 *         every other file's outgoing edges in a post-pass.
 *
 * This file builds, caches and refreshes the index. Its shape lives in
 * `indexModel.ts`; the read-only views the route handlers serve live in
 * `queries.ts` (`fileFunctionsForBrowse` here adds the file-local fallback
 * while a build runs).
 *
 * Why server-side: the file edge graph requires resolving every import
 * specifier to a project-relative path (depends on tsconfig path
 * aliases and workspace package layouts the client doesn't have). The
 * call graph then layers on top — resolving a call against import
 * bindings requires the same machinery. Doing both once on the server
 * lets every projection be a cheap lookup.
 */

import { getHeapStatistics } from 'node:v8';
import { Effect, Schedule } from 'effect';
import { AppError } from '@cockpit/effect-core';
import { inSlice } from '../eventLoopBudget';
import { scanIndexFiles, readIndexSource, readGitIndexState, requireGitProject, diffIndexFiles, indexExclusion, type ExcludedIndexFile, type IndexScan, type SourceContent } from './indexFiles';
import { getServerParser, grammarForExtension, type ServerGrammarId } from './serverTreeSitter';
import type { Node } from 'web-tree-sitter';
import { SUPPORTED_GRAMMARS } from '../languageMap';
import {
  loadTsconfigs,
  loadWorkspaces,
  MAX_FILES,
} from './buildGraph';
import { emitBuildProgress } from './buildProgress';
import type { FileFunctionsResponse } from './types';
import type { ImportBinding } from '../extractCalls';
import { commentRanges } from './comments';
import type { ExtractedSymbol } from '../types';
// Importing the handlers barrel triggers per-language `registerHandler`
// side effects, so `getHandler(grammar)` below is guaranteed to find a
// handler for any grammar that `grammarForExtension` returns — which is a
// strict SUBSET of `SUPPORTED_GRAMMARS` (see the seeding loop). Extraction
// and resolution both go through the handler.
import { getHandler, tryGetHandler } from '../handlers';
import { dedupeQualifiedNames } from '../extractSymbols';
import { IndexSharing, type PreparedRelations, type SharedParse } from './indexSharing';
import { computeComplexity } from '../complexity';
import { computeBodyStarts } from '../bodyStart';
import type { SymbolAddr, IndexedLiteral, IndexedSymbol, IndexedFile, CodeIndex, ParsedFile } from './indexModel';
import { fileFunctionsFromIndex } from './queries';

// ============================================================================
// Edge helpers (the data model itself lives in indexModel.ts)
// ============================================================================

type IntraEdge = IndexedFile['intraCalls'][number];
type OutEdge = IndexedFile['outgoingCalls'][number];

/** Record one resolved call on `file`, merging repeated calls of the same pair.
 *  The one place edges are made (full build and single-file refresh alike), so
 *  the label rule holds everywhere: an edge is byName only while every call
 *  behind it was matched by name — one exact call makes it exact. */
function addSymbolEdge(
  file: IndexedFile,
  from: string,
  r: { addr: SymbolAddr; byName?: true },
  line: number,
  intraByKey: Map<string, IntraEdge>,
  outByKey: Map<string, OutEdge>,
): void {
  const intra = r.addr.filePath === file.path;
  const key = intra ? `${from}\u0000${r.addr.qualifiedName}` : `${from}\u0000${r.addr.filePath}\u0000${r.addr.qualifiedName}`;
  const existing = intra ? intraByKey.get(key) : outByKey.get(key);
  if (existing) {
    existing.lines.push(line);
    if (!r.byName) delete existing.byName;
    return;
  }
  const label = r.byName ? { byName: true as const } : {};
  if (intra) {
    const edge: IntraEdge = { from, to: r.addr.qualifiedName, lines: [line], ...label };
    intraByKey.set(key, edge);
    file.intraCalls.push(edge);
  } else {
    const edge: OutEdge = { from, to: { filePath: r.addr.filePath, qualifiedName: r.addr.qualifiedName }, lines: [line], ...label };
    outByKey.set(key, edge);
    file.outgoingCalls.push(edge);
  }
}

/** Every name a symbol answers to in `symbolsByName`: its own, plus the names a
 *  destructuring declaration binds. */
function lookupNames(s: IndexedSymbol): string[] {
  return s.boundNames ? [s.name, ...s.boundNames] : [s.name];
}

function addByName(map: Map<string, IndexedSymbol[]>, s: IndexedSymbol): void {
  for (const name of lookupNames(s)) {
    const list = map.get(name);
    if (list) list.push(s);
    else map.set(name, [s]);
  }
}

// ============================================================================
// Build
// ============================================================================

function flattenSymbols(filePath: string, syms: ExtractedSymbol[]): IndexedSymbol[] {
  const out: IndexedSymbol[] = [];
  function walk(arr: ExtractedSymbol[]) {
    for (const s of arr) {
      out.push({
        filePath,
        qualifiedName: s.qualifiedName,
        name: s.name,
        kind: s.kind,
        startLine: s.startLine,
        endLine: s.endLine,
        declLine: s.declLine,
        params: s.params,
        ...(s.boundNames ? { boundNames: s.boundNames } : {}),
        ...(s.static ? { static: true as const } : {}),
      });
      walk(s.children);
    }
  }
  walk(syms);
  return out;
}

// ============================================================================
// String-literal harvest (for searchIndex { includeLiterals: true })
// ============================================================================

/** Matches a string literal whose body looks like an identifier / dotted
 *  key / kebab-or-snake-case name. Quote opens with `'`, `"`, or `` ` ``;
 *  body is 3–64 chars of `[A-Za-z0-9_.-]` starting with a letter; quote
 *  closes with the SAME character (no escapes / no interpolation tokens,
 *  since those wouldn't be identifier-shaped anyway).
 *
 *  Tuned to catch: tool names (`user_profile`), event names
 *  (`task.created`), config keys (`FEATURE_X_ENABLED`), route paths
 *  (`api.v1.users`), cron specs (`hello-world-cron`).
 *  Tuned to skip: SQL fragments (whitespace), JSX text (whitespace /
 *  punctuation), URLs (`/`), prose (whitespace / punctuation), tiny
 *  noise (1–2 chars), oversize prompts (> 64 chars). */
const IDENT_STRING_RE =
  /(['"`])([A-Za-z][A-Za-z0-9_.-]{2,63})\1/g;

/** Per-file cap. Source input is already size-capped (indexFiles.ts); this guards the
 *  pathological case of a generated `enum` of thousands of names. */
const MAX_LITERALS_PER_FILE = 500;

/** Walk the raw source for identifier-shaped string literals. Returns
 *  hits with 1-based line numbers, attributed to the smallest enclosing
 *  flat symbol when possible. Deduplicated by `(value, line)` so two
 *  occurrences of `"foo"` on the same line collapse to one hit. */
function extractStringLiterals(
  source: string,
  flatSymbols: IndexedSymbol[],
): IndexedLiteral[] {
  const out: IndexedLiteral[] = [];
  const seen = new Set<string>();

  // Precompute line offsets once — `source.slice(0, idx).split("\n").length`
  // is O(n) per match and quickly becomes the dominant cost on big files.
  const lineStarts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10 /* \n */) lineStarts.push(i + 1);
  }
  // Binary search: largest j with lineStarts[j] <= idx → line = j + 1.
  function lineOf(idx: number): number {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (lineStarts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  IDENT_STRING_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IDENT_STRING_RE.exec(source)) !== null) {
    if (out.length >= MAX_LITERALS_PER_FILE) break;
    const value = m[2];
    const line = lineOf(m.index);
    const key = `${value}\u0000${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const enclosing = findEnclosingFlat(flatSymbols, line);
    out.push({
      value,
      line,
      ...(enclosing ? { enclosingQname: enclosing.qualifiedName } : {}),
    });
  }
  return out;
}

export interface ParsedSource {
  grammar: ServerGrammarId;
  root: Node;
  handler: ReturnType<typeof getHandler>;
  symbolsTree: ExtractedSymbol[];
  /** Flattened symbols with `complexity` and `bodyLine` filled in. */
  flatSymbols: IndexedSymbol[];
}

/**
 * Parse one source file and extract its symbols the way the index does, then
 * hand the live tree to `analyse`; the tree is freed when it settles. Null for
 * files the index skips (no grammar, over the size limit, minified). Analyses that need
 * the syntax tree itself (clones) go through here so their qualified names and
 * line ranges always match the index's.
 *
 * Every stage runs through `inSlice`, so one file never holds the main thread
 * for longer than its largest single stage (eventLoopBudget.ts). The tree is
 * private to this call, so yielding while it is live is safe. `analyse` runs
 * as one unit; analyses with several heavy stages slice them themselves.
 */
export async function withParsedSource<T>(
  relPath: string,
  input: SourceContent,
  analyse: (parsed: ParsedSource) => T | Promise<T>,
): Promise<T | null> {
  const grammar = grammarForExtension(relPath);
  if (!grammar) return null;
  const { source } = input;
  if (indexExclusion(relPath, input)) return null;
  const parser = await getServerParser(grammar);
  const tree = await inSlice(() => parser.parse(source));
  if (!tree) throw new AppError({ message: `Unable to parse ${relPath}` });
  try {
    const handler = getHandler(grammar);
    const { symbolsTree, flatSymbols } = await inSlice(() => {
      const symbolsTree = handler.extractSymbols(tree.rootNode, source);
      // Every language funnels through here, so the qname-uniqueness invariant
      // gets enforced once for all of them — the Go / Rust handlers have their
      // own extraction paths and never see extractSymbolsFromTree.
      dedupeQualifiedNames(symbolsTree);
      return { symbolsTree, flatSymbols: flattenSymbols(relPath, symbolsTree) };
    });
    await inSlice(() => {
      const complexity = computeComplexity(tree.rootNode, grammar, flatSymbols);
      const bodyStarts = computeBodyStarts(tree.rootNode, flatSymbols);
      for (const s of flatSymbols) {
        const c = complexity.get(s.qualifiedName);
        if (c !== undefined) s.complexity = c;
        const b = bodyStarts.get(s.qualifiedName);
        if (b !== undefined) s.bodyLine = b;
      }
    });
    return await inSlice(() => analyse({ grammar, root: tree.rootNode, handler, symbolsTree, flatSymbols }));
  } finally {
    tree.delete();
  }
}

function parseOneFile(relPath: string, input: SourceContent): Promise<ParsedFile | null> {
  return withParsedSource(relPath, input, async ({ grammar, root, handler, symbolsTree, flatSymbols }) => {
    // Per-language extraction goes through the handler. The handler
    // emits a single combined `bindings` array (regular imports +
    // re-exports, the latter marked `isReexport: true`). codeIndex
    // stores that array directly on IndexedFile.importBindings; the
    // handler's resolveCall implementation reads back via
    // `b.isReexport` filtering when it needs to walk barrel chains.
    const { specs: importSpecifiers, bindings: importBindings } = handler.extractImports(root);
    const rawCalls = await inSlice(() => handler.extractCallSites(root, flatSymbols));
    // Literal harvest runs on the same source we just parsed — language-
    // agnostic regex, no extra IO. Skipped on minified bundles by the
    // source size cap above; sub-ms per typical source file.
    const literals = await inSlice(() => extractStringLiterals(input.source, flatSymbols));
    const comments = await inSlice(() => commentRanges(root));
    return {
      path: relPath,
      language: grammar,
      symbolsTree,
      flatSymbols,
      importBindings,
      importSpecifiers,
      rawCalls,
      literals,
      comments,
      sourceHash: input.hash,
    };
  });
}

/** Find the SMALLEST symbol whose range contains `line`. Innermost wins
 *  (a method inside a class wins over the class itself). Used to attach
 *  a call site to the function/method that contains it. */
function findEnclosingFlat(symbols: IndexedSymbol[], line: number): IndexedSymbol | null {
  let best: IndexedSymbol | null = null;
  for (const s of symbols) {
    if (s.startLine <= line && line <= s.endLine) {
      if (!best || s.endLine - s.startLine < best.endLine - best.startLine) {
        best = s;
      }
    }
  }
  return best;
}

interface IndexBaseline {
  hashes: Map<string, string>;
  configHash: string;
  scanTruncated: boolean;
  git: IndexScan['git'];
  facts: Map<string, ParsedFile | null>;
}
const baselines = new WeakMap<CodeIndex, IndexBaseline>();

async function buildIndexSnapshot(cwd: string, scan: IndexScan, previous?: CodeIndex, force = false): Promise<CodeIndex> {
  const startedAt = Date.now();
  const prior = previous && baselines.get(previous);
  const delta = diffIndexFiles(prior?.hashes ?? new Map(), scan.hashes);
  const rebuild = force || delta.rebuild || prior?.configHash !== scan.configHash || prior?.git.head !== scan.git.head
    || prior?.git.busy !== scan.git.busy || prior?.git.commonDir !== scan.git.commonDir;
  const files = [...scan.sources.keys()].sort();
  const truncated = scan.truncated;
  const fileSet = new Set(files);

  // 2. tsconfigs (per-scope alias maps) + workspace packages (for monorepos).
  //    Kept here for `CodeIndex` shape compatibility (legacy consumers
  //    expect these on the index). The TS handler reads its own copies
  //    via `buildProjectContext` for its resolveSpecifier calls — we
  //    don't share the value because handler contexts are opaque to
  //    this orchestration layer.
  emitBuildProgress(cwd, 'contexts', 0, files.length, undefined, true);
  const tsconfigs = await loadTsconfigs(cwd, scan.contextFiles);
  const workspaces = await loadWorkspaces(cwd, fileSet, scan.contextFiles);

  // 3. Build per-grammar project contexts. Each handler reads
  //    whatever filesystem state it needs (tsconfigs / workspaces /
  //    src-layout detection / etc.) once per build. Stored opaquely
  //    so the resolution loop just looks up by grammar id.
  const projectContexts = new Map<string, unknown>();
  // Seed a context for every registered grammar — adding a new
  // language is "register a handler", and this loop picks it up
  // automatically. Cost is one filesystem-light read per language;
  // negligible relative to the per-file parse pass below.
  //
  // `tryGetHandler`, not `getHandler`: `SUPPORTED_GRAMMARS` means "grammars
  // whose .wasm we bundle", which is NOT the same set as "grammars with a
  // handler". A grammar may legitimately be bundled for the block-level diff
  // (a browser-side, parse-on-demand path) without ever being indexed. Every
  // bundled grammar happens to have a handler today, but this loop runs on
  // EVERY index build for EVERY project, so `getHandler`'s throw-on-missing
  // would turn "someone bundled a grammar" into "the project graph is dead
  // everywhere". `grammarForExtension` is the real gate on what gets indexed,
  // so skipping here cannot strand a later phase without its context.
  for (const grammar of SUPPORTED_GRAMMARS) {
    const handler = tryGetHandler(grammar);
    if (!handler) continue;
    projectContexts.set(grammar, await handler.buildProjectContext(cwd, fileSet, scan.contextFiles));
  }

  // Reuse immutable parse facts, then resolve every relation against the new file set.
  const totalToParse = files.length;
  let parsedCount = 0;
  let reparsed = 0;
  emitBuildProgress(cwd, 'parsing', 0, totalToParse, undefined, true);
  const facts = new Map<string, ParsedFile | null>();
  const sharedParses = new Map<string, SharedParse>();
  // Serial on purpose: parsing is CPU work on the main thread, so concurrency
  // bought nothing but let every worker pass the yield check in one turn.
  // withParsedSource yields between its own stages (eventLoopBudget.ts).
  const parsed: ParsedFile[] = [];
  for (const f of files) {
    // Bookkeeping below is cheap; parseOneFile slices its own stages.
    await inSlice(() => undefined);
    const unchanged = !force && prior?.git.commonDir === scan.git.commonDir && prior?.hashes.get(f) === scan.hashes.get(f);
    const reuse = unchanged && prior?.facts.has(f);
    const grammar = grammarForExtension(f);
    const shared = !force && !reuse && grammar
      ? sharing.findParse(scan.git.commonDir, f, grammar, scan.hashes.get(f)!) : undefined;
    if (shared) sharedParses.set(f, shared);
    const result = reuse ? prior!.facts.get(f)! : shared?.facts ?? await parseOneFile(f, scan.sources.get(f)!);
    if (!reuse && !shared) reparsed++;
    facts.set(f, result);
    if (result) parsed.push(result);
    parsedCount++;
    emitBuildProgress(cwd, 'parsing', parsedCount, totalToParse, f);
  }

  // 5. Resolve each import specifier → project file (or drop as external).
  //    Per-file: look up the language handler, get its project context,
  //    and delegate to handler.resolveSpecifier. The handler owns ALL
  //    language-specific resolution (TS aliases / workspaces, Python
  //    dotted-paths and relative dots) — codeIndex stays language-
  //    agnostic at this layer.
  emitBuildProgress(cwd, 'resolving', totalToParse, totalToParse, undefined, true);
  const indexedFiles = new Map<string, IndexedFile>();
  for (const f of parsed) {
    await inSlice(() => {
      const handler = getHandler(f.language as Parameters<typeof getHandler>[0]);
      const ctx = projectContexts.get(f.language);

      const resolvedImports = new Map<string, string>();
      const importedFiles = new Set<string>();
      for (const spec of f.importSpecifiers) {
        if (resolvedImports.has(spec)) continue;
        const resolved = handler.resolveSpecifier(spec, f.path, ctx, fileSet);
        if (resolved && resolved !== f.path) {
          resolvedImports.set(spec, resolved);
          importedFiles.add(resolved);
        }
      }

      // Precomputed lookup maps — built once here so handler.resolveCall
      // and the API projections don't re-scan flatSymbols /
      // importBindings linearly per callsite. See IndexedFile jsdoc.
      const reused = (prior?.facts.get(f.path) === f ? previous?.files.get(f.path) : undefined)
        ?? sharedParses.get(f.path)?.lookups;
      const symbolsByName = reused?.symbolsByName ?? new Map<string, IndexedSymbol[]>();
      const symbolsByQname = reused?.symbolsByQname ?? new Map<string, IndexedSymbol>();
      for (const s of reused ? [] : f.flatSymbols) {
        symbolsByQname.set(s.qualifiedName, s);
        addByName(symbolsByName, s);
      }
      const bindingsByLocalName = reused?.bindingsByLocalName ?? new Map<string, ImportBinding>();
      const reexportsByLocalName = reused?.reexportsByLocalName ?? new Map<string, ImportBinding>();
      for (const b of reused ? [] : f.importBindings) {
        if (b.isReexport) reexportsByLocalName.set(b.localName, b);
        else bindingsByLocalName.set(b.localName, b);
      }

      indexedFiles.set(f.path, {
        path: f.path,
        language: f.language,
        mtime: scan.sources.get(f.path)!.mtime,
        symbolsTree: f.symbolsTree,
        flatSymbols: f.flatSymbols,
        literals: f.literals,
        comments: f.comments,
        sourceHash: f.sourceHash,
        importedFiles,
        importedBy: new Set(),
        importBindings: f.importBindings,
        resolvedImports,
        intraCalls: [],
        outgoingCalls: [],
        incomingCalls: [],
        externalCalls: [],
        methodCalls: [],
        symbolsByName,
        symbolsByQname,
        bindingsByLocalName,
        reexportsByLocalName,
      });
    });
  }

  // 5. Invert file-level imports → importedBy.
  for (const f of indexedFiles.values()) {
    await inSlice(() => {
      for (const target of f.importedFiles) {
        const t = indexedFiles.get(target);
        if (t) t.importedBy.add(f.path);
      }
    });
  }

  emitBuildProgress(cwd, 'edges', totalToParse, totalToParse, undefined, true);

  // 6. Resolve calls per file via the per-language handler.
  //
  // The handler returns a list of `CallResolution` entries per call
  // site. Multiple entries support the JS/TS bare-name case where
  // `foo()` matches multiple local symbols (function + same-named
  // class method) — without type info we emit edges to all
  // candidates. codeIndex translates each resolution to a legacy
  // edge type:
  //
  //    'symbol' + addr.filePath === fromFile.path → intra
  //    'symbol' + addr.filePath !== fromFile.path → outgoing (cross)
  //    'external'                                  → externalCalls
  //    'method-unresolved'                         → methodCalls
  //
  // Dedup-by-key + line-list accumulation stays here at the
  // orchestration layer (handler doesn't see the file's edge state).
  for (const f of parsed) {
    await inSlice(() => {
      const file = indexedFiles.get(f.path)!;
      const handler = getHandler(f.language as Parameters<typeof getHandler>[0]);
      const ctx = projectContexts.get(f.language);

      const intraByKey = new Map<string, IntraEdge>();
      const outByKey = new Map<string, OutEdge>();
      const extByKey = new Map<
        string,
        { from: string; packageSpec: string; importedName: string; lines: number[] }
      >();
      const methodByKey = new Map<
        string,
        {
          from: string;
          receiverName: string;
          methodName: string;
          receiverFilePath: string;
          lines: number[];
        }
      >();

      for (const call of f.rawCalls) {
        const from = findEnclosingFlat(file.flatSymbols, call.line);
        // Caller can be ANY top-level symbol kind — `export const x =
        // createX()` is a real edge from `x` to `createX`. Skip when
        // the enclosing symbol can't be found at all (calls in
        // module-level statements outside any tracked symbol).
        if (!from) continue;

        const resolutions = handler.resolveCall(call, from, file, indexedFiles, ctx);
        for (const r of resolutions) {
          if (r.kind === 'symbol') {
            addSymbolEdge(file, from.qualifiedName, r, call.line, intraByKey, outByKey);
          } else if (r.kind === 'external') {
            const key = `${from.qualifiedName}${r.packageSpec}${r.name}`;
            const existing = extByKey.get(key);
            if (existing) {
              existing.lines.push(call.line);
            } else {
              const edge = {
                from: from.qualifiedName,
                packageSpec: r.packageSpec,
                importedName: r.name,
                lines: [call.line],
              };
              extByKey.set(key, edge);
              file.externalCalls.push(edge);
            }
          } else if (r.kind === 'method-unresolved') {
            // Recover receiverFilePath from the file's import bindings —
            // the handler doesn't surface it, but it's cheap to look up
            // here (at most one local binding per receiver name per
            // file). Skip re-exports — they don't introduce a local
            // name, so they couldn't have been the receiver.
            const recvBinding = file.bindingsByLocalName.get(r.receiverName);
            const recvFilePath = recvBinding
              ? file.resolvedImports.get(recvBinding.specifier) ?? ''
              : '';
            const key = `${from.qualifiedName}${r.receiverName}${r.methodName}`;
            const existing = methodByKey.get(key);
            if (existing) {
              existing.lines.push(call.line);
            } else {
              const edge = {
                from: from.qualifiedName,
                receiverName: r.receiverName,
                methodName: r.methodName,
                receiverFilePath: recvFilePath,
                lines: [call.line],
              };
              methodByKey.set(key, edge);
              file.methodCalls.push(edge);
            }
          }
        }
      }
      // Sort each edge's lines ascending so clients pick lines[0] = first
      // call site in source order.
      for (const e of file.intraCalls) e.lines.sort((a, b) => a - b);
      for (const e of file.outgoingCalls) e.lines.sort((a, b) => a - b);
      for (const e of file.externalCalls) e.lines.sort((a, b) => a - b);
      for (const e of file.methodCalls) e.lines.sort((a, b) => a - b);
    });
  }

  // 7. Invert outgoing → incoming. Lines flow through unchanged:
  // they refer to the CALLER's file ("where in the caller does this
  // call happen") in both directions, which is `file` here.
  //
  // Outgoing.lines is treated as read-only after this pass (the
  // earlier dedup loop already sorted them in place), so the
  // incoming view shares the SAME array reference. Saves N copies
  // worth of allocations + heap churn — for a kiowi-sized project
  // this is hundreds of MB of redundant arrays avoided.
  for (const file of indexedFiles.values()) {
    await inSlice(() => {
      for (const out of file.outgoingCalls) {
        const target = indexedFiles.get(out.to.filePath);
        if (!target) continue;
        target.incomingCalls.push({
          from: { filePath: file.path, qualifiedName: out.from },
          to: out.to.qualifiedName,
          lines: out.lines,
          ...(out.byName ? { byName: true as const } : {}),
        });
      }
    });
  }

  // indexExclusion scans each source for line lengths: per-file CPU like the rest.
  const excludedFiles: ExcludedIndexFile[] = [];
  for (const filePath of files) {
    await inSlice(() => {
      const excluded = indexExclusion(filePath, scan.sources.get(filePath)!);
      if (excluded) excludedFiles.push(excluded);
    });
  }
  const index: CodeIndex = {
    cwd, files: indexedFiles, truncated,
    fileCountCap: truncated ? MAX_FILES : undefined,
    excludedFiles,
    tsconfigs, workspaces, projectContexts, fileSet,
    generatedAt: Date.now(), buildMs: Date.now() - startedAt,
    revision: (previous?.revision ?? 0) + 1,
    update: { mode: !previous ? 'initial' : rebuild ? 'rebuild' : 'incremental', changedFiles: delta.count, parsedFiles: reparsed },
  };
  // Too-large supported sources are deliberate exclusions, never silent success.
  // Minified bundles are excluded by policy: listed, but not a coverage gap.
  const minified = excludedFiles.filter(e => e.reason === 'minified').length;
  index.truncated ||= parsed.length + minified < files.length;
  baselines.set(index, { hashes: scan.hashes, configHash: scan.configHash, scanTruncated: scan.truncated, git: scan.git, facts });
  return index;
}

// ============================================================================
// Cache (in-memory, per cwd)
// ============================================================================

const indexCache = new Map<string, CodeIndex>();
const sharing = new IndexSharing();
/** ms epoch of the last read of each cached index — what the idle sweep
 *  (`evictIdleCodeIndexes`) measures. Entries outlive their index harmlessly
 *  and are pruned by the sweep. */
const indexLastUsed = new Map<string, number>();
const inflight = new Map<string, Promise<CodeIndex>>();

/** Total flattened symbols in one index. Used for diagnostics and legacy estimates. */
export function countIndexSymbols(index: CodeIndex): number {
  let n = 0;
  for (const f of index.files.values()) n += f.flatSymbols.length;
  return n;
}

/** A best-effort heap budget: unique parse/relation blocks plus per-worktree
 * roots. Sharing must not charge the same payload once per worktree. Keep the
 * existing 2 GiB ceiling and 1 GiB reserve for the rest of the application. */
export function codeMapBudgetForHeap(heapLimitBytes: number): number {
  return Math.max(MIN_BUDGET_BYTES, Math.min(heapLimitBytes - HEAP_RESERVED_BYTES, MAX_BUDGET_BYTES));
}
const BYTES_PER_SYMBOL = 4_000;
const HEAP_RESERVED_BYTES = 1024 ** 3;
const MIN_BUDGET_BYTES = 250_000 * BYTES_PER_SYMBOL;
const MAX_BUDGET_BYTES = 2 * 1024 ** 3;
export const MAX_CACHED_BYTES = codeMapBudgetForHeap(getHeapStatistics().heap_size_limit);

/**
 * Recency and `keep` rules shared by `enforceCodeMapBudget` (below).
 *
 * `Map` preserves insertion order and `getCodeIndex` re-inserts on every
 * cache hit, so iteration order IS least-recently-used order — no separate
 * access-time bookkeeping.
 *
 * `keep` is never evicted: it is the entry the caller just built and is
 * about to return, and dropping it would both waste the build and hand back
 * an index that is no longer cached (so the next call rebuilds it, forever).
 * That means the budget can legitimately be exceeded by a single oversized
 * project — the budget cannot shrink a single oversized index.
 */
/**
 * Test-only handle on the module-private cache. NEVER call from production
 * code — the cache is a process-wide singleton and these bypass every
 * lifecycle guarantee `getCodeIndex` provides.
 *
 * It exists because the eviction path cannot be driven any other way:
 * `getCodeIndex` calls `buildIndexSnapshot` through a direct local binding, so
 * an ESM spy on the module export does not intercept it (an earlier version
 * of the eviction tests "passed" for exactly that reason — the stub never
 * ran and every assertion was vacuously true), and a real fixture cannot
 * practically exhaust the process-wide heap budget.
 */
export const __indexCacheTesting = {
  seed(cwd: string, index: CodeIndex, lastUsedAt = Date.now()): void {
    sharing.release(cwd);
    indexCache.set(cwd, index);
    indexLastUsed.set(cwd, lastUsedAt);
  },
  has(cwd: string): boolean {
    return indexCache.has(cwd);
  },
  keys(): string[] {
    return [...indexCache.keys()];
  },
  clear(): void {
    invalidateIndex();
    indexLastUsed.clear();
  },
  evict(keep: string, reserveBytes = 0): void {
    enforceCodeMapBudget(keep, reserveBytes);
  },
  sharingStats: () => sharing.stats(),
  estimatedBytes: () => cachedIndexBytes(),
};

function cachedIndexBytes(): number {
  let bytes = sharing.estimatedBytes();
  // Legacy/test indexes without a published sharing lease retain the old estimate.
  for (const [cwd, index] of indexCache) if (!sharing.has(cwd)) bytes += countIndexSymbols(index) * BYTES_PER_SYMBOL;
  return bytes;
}

/** Evict least-recently-used indexes; keep the index being returned. */
export function enforceCodeMapBudget(keep: string, reserveBytes = 0): void {
  for (const cwd of indexCache.keys()) {
    if (cachedIndexBytes() + reserveBytes <= MAX_CACHED_BYTES) break;
    if (cwd === keep) continue;
    releaseIndex(cwd);
    console.log(`[codeIndex] evicted ${cwd} — cache over estimated byte budget`);
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Idle eviction — release projects nobody is using, budget or not.
//
// The size budget only evicts when a NEW project needs room, so indexes built
// once and never read again stayed resident for the life of the server. An
// index unread for INDEX_IDLE_MS is dropped; the next
// code-graph request rebuilds it.
// ────────────────────────────────────────────────────────────────────────────

/** An index unread for this long is released. */
export const INDEX_IDLE_MS = 15 * 60_000;
const IDLE_SWEEP_EVERY = '5 minutes';

/** Drop every cached index unread since
 *  `now - INDEX_IDLE_MS`. In-flight builds are
 *  never touched. Returns the evicted cwds. */
export function evictIdleCodeIndexes(now = Date.now()): string[] {
  const cutoff = now - INDEX_IDLE_MS;
  const evicted: string[] = [];
  for (const [cwd, idx] of [...indexCache]) {
    if (inflight.has(cwd)) continue;
    const lastUsed = indexLastUsed.get(cwd) ?? 0;
    if (lastUsed >= cutoff) continue;
    releaseIndex(cwd);
    evicted.push(cwd);
    console.log(
      `[codeIndex] released idle ${cwd} (${countIndexSymbols(idx)} symbols, unread for ` +
        `${Math.round((now - lastUsed) / 60_000)} min)`,
    );
  }
  for (const cwd of indexLastUsed.keys()) {
    if (!indexCache.has(cwd)) indexLastUsed.delete(cwd);
  }
  return evicted;
}

let idleSweeperStarted = false;

/** Start the periodic idle sweep. Idempotent; called once at server boot
 *  (src/lib/codeIndexSync.ts), not on import, so tests stay timer-free. */
export function startCodeIndexIdleSweeper(): void {
  if (idleSweeperStarted) return;
  idleSweeperStarted = true;
  Effect.runFork(
    Effect.sync(() => {
      evictIdleCodeIndexes();
    }).pipe(
      Effect.delay(IDLE_SWEEP_EVERY),
      Effect.repeat(Schedule.spaced(IDLE_SWEEP_EVERY)),
    ),
  );
}

// One owner per project serializes scans/builds and owns its subscription.
interface ProjectUpdates {
  version: number;
  publishedVersion: number;
  generation: number;
  force: boolean;
  retired?: boolean;
  runningGeneration?: number;
  unsubscribe?: () => void;
}
const updates = new Map<string, ProjectUpdates>();
const buildFailures = new Map<string, unknown>();
export type WatcherSubscriber = (cwd: string, onDirty: () => void) => (() => void);
let watcherSubscriber: WatcherSubscriber | null = null;

export function registerWatcherSubscriber(fn: WatcherSubscriber | null): void {
  watcherSubscriber = fn;
  for (const [cwd, state] of updates) {
    state.unsubscribe?.();
    state.unsubscribe = fn?.(cwd, () => markIndexDirty(cwd));
  }
}

export function markIndexDirty(cwd: string): void {
  const state = updates.get(cwd);
  if (state) state.version++;
}

function ownerFor(cwd: string): ProjectUpdates {
  let state = updates.get(cwd);
  if (!state) {
    state = { version: 0, publishedVersion: -1, generation: 0, force: false };
    updates.set(cwd, state);
    state.unsubscribe = watcherSubscriber?.(cwd, () => markIndexDirty(cwd));
  } else if (state.retired) {
    state.retired = false;
    state.unsubscribe = watcherSubscriber?.(cwd, () => markIndexDirty(cwd));
  }
  return state;
}

function touchIndex(cwd: string, index: CodeIndex): void {
  indexCache.delete(cwd);
  indexCache.set(cwd, index);
  indexLastUsed.set(cwd, Date.now());
}

function releaseIndex(cwd: string): void {
  sharing.release(cwd);
  indexCache.delete(cwd);
  indexLastUsed.delete(cwd);
  buildFailures.delete(cwd);
  const state = updates.get(cwd);
  if (!state) return;
  state.generation++;
  state.retired = true;
  state.unsubscribe?.();
  state.unsubscribe = undefined;
  if (!inflight.has(cwd)) updates.delete(cwd);
}

export interface GetIndexOptions { forceRefresh?: boolean }

/** Every project query verifies membership and content, even without events. */
export async function getCodeIndex(cwd: string, opts: GetIndexOptions = {}): Promise<CodeIndex> {
  const state = ownerFor(cwd);
  if (opts.forceRefresh) {
    state.generation++;
    state.version++;
    state.force = true;
    buildFailures.delete(cwd);
  }
  const requiredVersion = state.version;
  for (let attempt = 0; attempt < 3; attempt++) {
    const running = inflight.get(cwd);
    if (running) {
      const generation = state.runningGeneration;
      // A forced request may supersede a task already reading the old workspace.
      const result = await running.then(
        (index) => ({ index, error: undefined }),
        (error: unknown) => ({ index: undefined, error }),
      );
      if (state.force || generation !== state.generation) continue;
      if (result.error) throw result.error;
      if (!opts.forceRefresh && result.index && baselines.get(result.index)?.git.busy) {
        throw new AppError({ message: 'Workspace is changing: finish the Git operation or explicitly rebuild the index' });
      }
      if (state.publishedVersion >= requiredVersion && result.index && indexCache.get(cwd) === result.index) {
        touchIndex(cwd, result.index);
        return result.index;
      }
      continue;
    }
    const generation = state.generation;
    const version = state.version;
    const force = state.force;
    state.force = false;
    state.runningGeneration = generation;
    const task = (async () => {
      const scan = await scanIndexFiles(cwd, force);
      const cached = indexCache.get(cwd);
      const prior = cached && baselines.get(cached);
      const delta = diffIndexFiles(prior?.hashes ?? new Map(), scan.hashes);
      const unchanged = !force && cached && prior && !delta.count && prior.configHash === scan.configHash
        && prior.git.busy === scan.git.busy && prior.git.commonDir === scan.git.commonDir && prior.scanTruncated === scan.truncated;
      const next = unchanged ? cached : await buildIndexSnapshot(cwd, scan, cached, force);
      // Relation hashing is sliced (it yields), so it runs before the checks
      // below: nothing may await between them and the synchronous commit.
      // Another root published meanwhile → prepare again, so concurrent cold
      // builds of one repository still share their equal relations.
      let prepared: PreparedRelations | undefined;
      for (;;) {
        prepared = unchanged ? undefined : await sharing.prepareRelations(next, scan.git.commonDir);
        const end = await readGitIndexState(cwd);
        if (end.commonDir !== scan.git.commonDir || (!force && (end.busy || end.head !== scan.git.head))) {
          throw new AppError({ message: 'Workspace changed during indexing; retry after the Git operation finishes' });
        }
        if (state.generation !== generation || updates.get(cwd) !== state) {
          throw new AppError({ message: 'Index update was superseded; retry the query' });
        }
        if (!prepared || sharing.isCurrent(prepared)) break;
      }
      // HEAD can advance on an ordinary commit with identical workspace content.
      if (unchanged && prior) baselines.set(next, { ...prior, git: scan.git });
      if (prepared) {
        const baseline = baselines.get(next)!;
        sharing.publish(next, scan.git.commonDir, baseline.hashes, baseline.facts, prepared);
      }
      state.publishedVersion = version;
      touchIndex(cwd, next);
      buildFailures.delete(cwd);
      enforceCodeMapBudget(cwd);
      return next;
    })();
    // Retain the task until completion even when invalidated: never run two builds.
    const tracked = task.catch((error: unknown) => {
      // Only the current build owner can publish diagnostics. A superseded
      // task must not overwrite a rebuild's state or resurrect an evicted cwd.
      if (updates.get(cwd) === state && state.generation === generation && !state.force) {
        buildFailures.set(cwd, error);
      }
      throw error;
    }).finally(() => {
      if (inflight.get(cwd) === tracked) inflight.delete(cwd);
      if (state.retired && !state.force && updates.get(cwd) === state) {
        state.unsubscribe?.();
        updates.delete(cwd);
      }
      emitBuildProgress(cwd, 'done', 0, 0, undefined, true);
    });
    inflight.set(cwd, tracked);
    const result = await tracked;
    // This caller may have started work on behalf of a queued explicit rebuild.
    if (!opts.forceRefresh && baselines.get(result)?.git.busy) {
      throw new AppError({ message: 'Workspace is changing: finish the Git operation or explicitly rebuild the index' });
    }
    return result;
  }
  throw new AppError({ message: 'Workspace is changing; retry the index query' });
}

export function invalidateIndex(cwd?: string): void {
  const paths = cwd ? [cwd] : [...new Set([...indexCache.keys(), ...updates.keys()])];
  for (const p of paths) releaseIndex(p);
}

/** A read of the last complete revision, with no IO or implicit update. */
export function peekCodeIndex(cwd: string): CodeIndex | null {
  const cached = indexCache.get(cwd);
  if (cached) touchIndex(cwd, cached);
  return cached ?? null;
}

/** Only explicit rebuild UI calls this; a failure must not create a refetch loop. */
export function ensureCodeIndex(cwd: string, opts: GetIndexOptions = {}): void {
  if (!opts.forceRefresh && buildFailures.has(cwd)) return;
  // getCodeIndex records failures before emitting completion for every caller.
  getCodeIndex(cwd, opts).catch(() => {});
}

export function codeIndexBuilding(cwd: string): boolean { return inflight.has(cwd); }
export function codeIndexBuildFailed(cwd: string): boolean { return buildFailures.has(cwd); }

// ============================================================================
// File-local projection — one file, no project index.
// ============================================================================

/** Verify only the focal content; cross-file data remains tied to a published revision. */
export async function fileFunctionsForBrowse(cwd: string, relPath: string): Promise<FileFunctionsResponse | null> {
  await requireGitProject(cwd);
  const content = await readIndexSource(cwd, relPath);
  if (!content) return null;
  // The project may publish while the focal read is awaiting disk IO.
  const index = peekCodeIndex(cwd);
  const baseline = index && baselines.get(index);
  const state = updates.get(cwd);
  const failure = buildFailures.get(cwd) as { message?: string; cause?: unknown } | undefined;
  const indexUpdateError = failure?.cause instanceof Error ? failure.cause.message : failure?.message;
  const crossFilePending = codeIndexBuilding(cwd);
  if (index && baseline?.hashes.get(relPath) === content.hash && (!state || state.version === state.publishedVersion)) {
    const payload = fileFunctionsFromIndex(index, relPath);
    if (payload) return { ...payload, mtimeMs: content.mtime, crossFileRevision: index.revision,
      crossFilePending, crossFileStale: crossFilePending || !!failure, indexUpdateError };
  }
  const local = await fileFunctionsLocal(cwd, relPath, content);
  return local ? { ...local, fileCount: index?.files.size ?? 0, crossFileStale: !!index,
    crossFileRevision: index?.revision, crossFilePending: codeIndexBuilding(cwd), indexUpdateError } : null;
}

/**
 * `fileFunctionsFromIndex`'s file-local layer — symbols and intra-file calls
 * — computed from the focal file alone, in the time it takes to parse it.
 *
 * Imports are deliberately dropped before call resolution. Resolving them
 * needs the project fileset; resolving against a one-file set would turn
 * every project import (`./b`, `@/lib/x`) into a phantom npm package. So
 * everything import-dependent — `externalCalls`, `methodCalls` and both
 * cross-file edge lists — comes back empty and belongs to the full index.
 *
 * Returns null when the file has no supported grammar or fails to parse.
 */
export async function fileFunctionsLocal(
  cwd: string,
  relPath: string,
  content?: SourceContent,
): Promise<FileFunctionsResponse | null> {
  await requireGitProject(cwd);
  const input = content ?? await readIndexSource(cwd, relPath);
  if (!input) return null;
  const parsed = await parseOneFile(relPath, input);
  if (!parsed) return null;
  const local: CodeIndex = {
    cwd,
    files: new Map(),
    truncated: false,
    tsconfigs: [],
    workspaces: new Map(),
    projectContexts: new Map([[parsed.language, parsed.language === 'go'
      ? await getHandler('go').buildProjectContext(cwd, new Set([parsed.path])) : undefined]]),
    fileSet: new Set([parsed.path]),
    generatedAt: Date.now(),
    buildMs: 0,
  };
  await buildIndexedFileEntry({ ...parsed, importBindings: [], importSpecifiers: [] }, local, input.mtime);
  return fileFunctionsFromIndex(local, parsed.path);
}

/** Build one isolated file-local projection; never publishes into the shared index. */
async function buildIndexedFileEntry(
  parsed: ParsedFile,
  index: CodeIndex,
  mtime: number,
): Promise<IndexedFile> {
  const handler = getHandler(parsed.language as Parameters<typeof getHandler>[0]);
  const ctx = index.projectContexts.get(parsed.language);

  const resolvedImports = new Map<string, string>();
  const importedFiles = new Set<string>();
  for (const spec of parsed.importSpecifiers) {
    if (resolvedImports.has(spec)) continue;
    const resolved = handler.resolveSpecifier(spec, parsed.path, ctx, index.fileSet);
    if (resolved && resolved !== parsed.path) {
      resolvedImports.set(spec, resolved);
      importedFiles.add(resolved);
    }
  }

  const symbolsByName = new Map<string, IndexedSymbol[]>();
  const symbolsByQname = new Map<string, IndexedSymbol>();
  for (const s of parsed.flatSymbols) {
    symbolsByQname.set(s.qualifiedName, s);
    addByName(symbolsByName, s);
  }
  const bindingsByLocalName = new Map<string, ImportBinding>();
  const reexportsByLocalName = new Map<string, ImportBinding>();
  for (const b of parsed.importBindings) {
    if (b.isReexport) reexportsByLocalName.set(b.localName, b);
    else bindingsByLocalName.set(b.localName, b);
  }

  const newEntry: IndexedFile = {
    path: parsed.path,
    language: parsed.language,
    mtime,
    symbolsTree: parsed.symbolsTree,
    flatSymbols: parsed.flatSymbols,
    literals: parsed.literals,
    comments: parsed.comments,
    sourceHash: parsed.sourceHash,
    importedFiles,
    importedBy: new Set<string>(),
    importBindings: parsed.importBindings,
    resolvedImports,
    intraCalls: [],
    outgoingCalls: [],
    incomingCalls: [],
    externalCalls: [],
    methodCalls: [],
    symbolsByName,
    symbolsByQname,
    bindingsByLocalName,
    reexportsByLocalName,
  };

  const intraByKey = new Map<string, IntraEdge>();
  const outByKey = new Map<string, OutEdge>();
  const extByKey = new Map<
    string,
    { from: string; packageSpec: string; importedName: string; lines: number[] }
  >();
  const methodByKey = new Map<
    string,
    {
      from: string;
      receiverName: string;
      methodName: string;
      receiverFilePath: string;
      lines: number[];
    }
  >();

  index.files.set(parsed.path, newEntry);

  for (const call of parsed.rawCalls) {
    const from = findEnclosingFlat(newEntry.flatSymbols, call.line);
    if (!from) continue;

    const resolutions = handler.resolveCall(call, from, newEntry, index.files, ctx);
    for (const r of resolutions) {
      if (r.kind === 'symbol') {
        addSymbolEdge(newEntry, from.qualifiedName, r, call.line, intraByKey, outByKey);
      } else if (r.kind === 'external') {
        const key = `${from.qualifiedName}${r.packageSpec}${r.name}`;
        const existing = extByKey.get(key);
        if (existing) {
          existing.lines.push(call.line);
        } else {
          const edge = {
            from: from.qualifiedName,
            packageSpec: r.packageSpec,
            importedName: r.name,
            lines: [call.line],
          };
          extByKey.set(key, edge);
          newEntry.externalCalls.push(edge);
        }
      } else if (r.kind === 'method-unresolved') {
        const recvBinding = newEntry.bindingsByLocalName.get(r.receiverName);
        const recvFilePath = recvBinding
          ? newEntry.resolvedImports.get(recvBinding.specifier) ?? ''
          : '';
        const key = `${from.qualifiedName}${r.receiverName}${r.methodName}`;
        const existing = methodByKey.get(key);
        if (existing) {
          existing.lines.push(call.line);
        } else {
          const edge = {
            from: from.qualifiedName,
            receiverName: r.receiverName,
            methodName: r.methodName,
            receiverFilePath: recvFilePath,
            lines: [call.line],
          };
          methodByKey.set(key, edge);
          newEntry.methodCalls.push(edge);
        }
      }
    }
  }
  for (const e of newEntry.intraCalls) e.lines.sort((a, b) => a - b);
  for (const e of newEntry.outgoingCalls) e.lines.sort((a, b) => a - b);
  for (const e of newEntry.externalCalls) e.lines.sort((a, b) => a - b);
  for (const e of newEntry.methodCalls) e.lines.sort((a, b) => a - b);

  return newEntry;
}

