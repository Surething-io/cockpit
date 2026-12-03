/**
 * The code index's data model — what `codeIndex.ts` builds and every
 * projection (`queries.ts`), handler and analytics pass reads.
 *
 * Types only: nothing here runs, so any module may import it without
 * pulling in the builder (and the handlers that the builder registers).
 */

import type { ImportBinding } from '../../../common/syntax/extractCalls';
import type { ExtractedSymbol, SymbolKind } from '../../../common/syntax/types';
import type { CommentRange } from './comments';
import type { ExcludedIndexFile } from './indexFiles';
import type { TsconfigScope, Workspace } from './buildGraph';

/** A symbol's address — uniquely identifies a symbol across the project. */
export interface SymbolAddr {
  filePath: string;
  qualifiedName: string;
}

/** An identifier-shaped string literal harvested from the source.
 *
 *  Why this exists: AST extraction only sees IDENTIFIERS (function /
 *  class / variable names). Tool names, event names, route paths,
 *  config keys and similar are commonly STRING LITERALS in source:
 *
 *    return { name: "user_profile", description: "...", ... }
 *
 *  Such strings are semantically equivalent to symbols for "where is
 *  X used / defined" queries — but `searchIndex` over `flatSymbols`
 *  alone misses them. `IndexedFile.literals` carries this second pool
 *  so `searchIndex({ includeLiterals: true })` can serve hits from it.
 *
 *  Filtered at extraction time to identifier-shaped strings (regex
 *  `^[A-Za-z][A-Za-z0-9_.-]{2,63}$`) so we don't index SQL fragments,
 *  JSX text, or human-readable error messages. */
export interface IndexedLiteral {
  /** Literal text (quotes already stripped). */
  value: string;
  /** 1-based line where the literal occurs in the file. */
  line: number;
  /** qname of the smallest enclosing function/class/method, if any.
   *  Undefined for top-level / module-scope literals. */
  enclosingQname?: string;
}

/** Flat record per symbol — used for the global byName lookup during call
 *  resolution and for fast single-symbol lookups inside one file. */
export interface IndexedSymbol extends SymbolAddr {
  name: string;
  kind: SymbolKind;
  startLine: number;
  endLine: number;
  /** Declaration line; see `FunctionNode.declLine`. */
  declLine: number;
  /** Parameter names for callables — propagated through to FunctionNode
   *  so the chip header can render `(req, res, next)`. See
   *  `ExtractedSymbol.params` for semantics; we just pass it through. */
  params?: string[];
  /** Cyclomatic complexity (functions / methods, grammars with a decision
   *  table — see codeMap/complexity.ts). */
  complexity?: number;
  /** Line the body's content starts on (functions / methods; codeMap/bodyStart.ts). */
  bodyLine?: number;
  /** See `ExtractedSymbol.boundNames`. */
  boundNames?: string[];
  /** See `ExtractedSymbol.static`. */
  static?: true;
}

export interface IndexedFile {
  path: string;
  language: string;
  /** Display freshness metadata; content hashes determine index reuse. */
  mtime: number;
  /** Hierarchical symbol tree (functions, classes, methods …). */
  symbolsTree: ExtractedSymbol[];
  /** Flattened symbols, used by `findEnclosing` and the call resolver. */
  flatSymbols: IndexedSymbol[];
  /** Identifier-shaped string literals harvested from the source.
   *  Searched only when `searchIndex(..., { includeLiterals: true })`.
   *  See `IndexedLiteral` for the filtering contract. Empty array when
   *  no qualifying literals were found in the file. */
  literals: IndexedLiteral[];
  /** Comment ranges of the parsed source (comments.ts) and that source's
   *  content hash (`contentHash`): a reader trusts the ranges on a fresh read
   *  only when the hash matches — equal length is no proof of equal text. */
  comments: CommentRange[];
  sourceHash: string;
  /** Resolved file → file edges (set of project-relative target paths). */
  importedFiles: Set<string>;
  /** Inverse of `importedFiles`. Filled in pass 2 of build. */
  importedBy: Set<string>;
  /** Local-name → (specifier, importedName) for call resolution.
   *  Includes both regular imports AND re-exports (the latter
   *  marked `isReexport: true`). Re-exports used to live in their
   *  own `reexports` field; folding into one array eliminated the
   *  duplicate "iterate barrel forwarding table" code path. */
  importBindings: ImportBinding[];
  /** Specifier → resolved file path. Same keys as importBindings.specifier. */
  resolvedImports: Map<string, string>;
  /** Calls within the file — both endpoints are local qualified names.
   *  `lines` collects every call-site line for the (from, to) pair so the
   *  client can position pins next to the actual call lines. Sorted asc. */
  intraCalls: Array<{ from: string; to: string; lines: number[]; byName?: true }>;
  /** Calls leaving this file. `to` is a remote symbol address. `lines`
   *  are call-site lines in THIS file (the caller side). */
  outgoingCalls: Array<{ from: string; to: SymbolAddr; lines: number[]; byName?: true }>;
  /** Calls entering this file. Filled in pass 2 by inverting outgoing.
   *  `lines` are call-site lines in the caller's file (NOT this file). */
  incomingCalls: Array<{ from: SymbolAddr; to: string; lines: number[]; byName?: true }>;
  /** Calls into modules that didn't resolve to any project file —
   *  npm packages, unresolved aliases, etc. Tracked here (rather than
   *  dropped on the floor) so chip view can surface them as "EXT"
   *  pins for visibility. `lines` are call-site lines in THIS file. */
  externalCalls: Array<{
    from: string;
    packageSpec: string;
    importedName: string;
    lines: number[];
  }>;
  /** "We saw a `obj.method()` call where `obj` is a project import,
   *  but couldn't locate `method` in `obj`'s home file" fallback.
   *  Visibility-only — chip view shows these as muted METHOD pins,
   *  not navigable. See `MethodCallEdge` in types.ts. */
  methodCalls: Array<{
    from: string;
    receiverName: string;
    methodName: string;
    receiverFilePath: string;
    lines: number[];
  }>;

  // === Precomputed lookup indexes ===
  // Each map below is built ONCE when this IndexedFile is constructed
  // (in `buildIndexSnapshot`). They turn what used to be linear
  // `flatSymbols.find / filter` and `importBindings.find` calls in
  // every handler.resolveCall invocation into O(1) lookups. With ~50
  // callsites × ~30 bindings per file × thousands of files, the linear
  // version was the dominant cost in the call-resolution pass.

  /** bare name → all flat symbols with that name. Used by bare-name
   *  call resolution (`foo()` → which local symbols match `foo`).
   *  Multiple matches are real — same-named function + class
   *  member is not unusual. */
  symbolsByName: Map<string, IndexedSymbol[]>;
  /** qualified name → flat symbol. Used by API projections
   *  (`fileFunctionsFromIndex`) to look up cross-file edge targets
   *  in O(1) instead of `targetFile.flatSymbols.find(...)` per edge. */
  symbolsByQname: Map<string, IndexedSymbol>;
  /** local name → import binding (regular imports only — no reexports).
   *  Used by handler.resolveCall for both receiver-based
   *  (`obj.method()` where `obj` is an import) and bare-name
   *  (`foo()` → import lookup) paths. Reexports go in the separate
   *  map below because they don't introduce a local name into this
   *  file's scope. */
  bindingsByLocalName: Map<string, ImportBinding>;
  /** Exported name → export binding (only `b.isReexport === true`).
   *  Includes JS/TS local exports with an empty specifier. All wildcard
   *  sources remain in importBindings; the '*' map entry is not exhaustive.
   *  Used by barrel-chain followers (`findExportedSymbol` /
   *  `findReceiverMethod` in the TS handler) — each chain hop tests
   *  whether THIS file forwards a name to consumers. */
  reexportsByLocalName: Map<string, ImportBinding>;
}

export interface CodeIndex {
  cwd: string;
  files: Map<string, IndexedFile>;
  truncated: boolean;
  fileCountCap?: number;
  excludedFiles?: ExcludedIndexFile[];
  tsconfigs: TsconfigScope[];
  workspaces: Map<string, Workspace>;
  /** Contexts and file membership belong to this published revision. */
  projectContexts: Map<string, unknown>;
  fileSet: Set<string>;
  revision?: number;
  update?: { mode: 'initial' | 'incremental' | 'rebuild'; changedFiles: number; parsedFiles: number };
  generatedAt: number;
  buildMs: number;
}

/** Per-file parse result before any cross-file resolution. */
export interface ParsedFile {
  path: string;
  language: string;
  symbolsTree: ExtractedSymbol[];
  flatSymbols: IndexedSymbol[];
  /** All file-level bindings — regular imports AND re-exports. Re-
   *  exports are marked `isReexport: true`; barrel-chain followers
   *  filter on that flag instead of using a parallel collection. */
  importBindings: ImportBinding[];
  importSpecifiers: string[];
  rawCalls: Array<{ calleeName: string; line: number; receiverName?: string }>;
  /** Identifier-shaped string literals (post-filter). See
   *  `extractStringLiterals` for the regex / size contract. */
  literals: IndexedLiteral[];
  /** Comment ranges of the parsed source (comments.ts) and that source's
   *  content hash (`contentHash`): a reader trusts the ranges on a fresh read
   *  only when the hash matches — equal length is no proof of equal text. */
  comments: CommentRange[];
  sourceHash: string;
}
