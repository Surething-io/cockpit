import type { ProjectContextFiles } from './types';
/**
 * TypeScript family handler — covers TS, TSX, JS, JSX, MJS, CJS.
 *
 * One handler instance, registered three times under three grammar
 * ids (TS / TSX / JS) — see `index.ts` for the registrations. Each
 * registration contributes its own `extensions` set; the handler
 * itself is grammar-agnostic at the method level because:
 *
 *   - `extractSymbols`, `extractImports`, `extractCallSites` all
 *     dispatch on tree-sitter NODE TYPES, not grammar id. The
 *     parser-bound rootNode already encodes which grammar parsed
 *     it, so a TS-shape AST and a JSX-shape AST flow through the
 *     same code without conditionals.
 *
 *   - The TS / TSX / JSX grammars share enough node-type vocabulary
 *     (`function_declaration`, `class_declaration`, `import_statement`,
 *     `call_expression`) that the existing implementation in
 *     `extractSymbols.ts` / `extractCalls.ts` / `extractImports.ts`
 *     handles all three with one code path; this handler calls them.
 *
 * Project resolution lives here: `buildProjectContext` loads tsconfig
 * path scopes and workspace packages, `resolveSpecifier` maps an import
 * to a project file, and `resolveCall` applies the call-resolution
 * contract (callResolution.test.ts: exact only where provable, byName
 * otherwise).
 */

import path from 'node:path';
import type { Node } from 'web-tree-sitter';
import type {
  CallResolution,
  ImportExtraction,
  LanguageHandler,
  ProjectContext,
} from './types';
import type { GrammarId } from '../../../common/syntax/languageMap';
import { extractSymbolsFromTree, qualify } from '../../../common/syntax/extractSymbols';
import {
  extractImportBindings,
  extractRawCalls,
  extractReexports,
  type RawCall,
  type ImportBinding,
} from '../../../common/syntax/extractCalls';
import { walkForJsTsImports } from '../projectGraph/extractImports';
import type { ExtractedSymbol } from '../../../common/syntax/types';
import type { IndexedFile, IndexedSymbol } from '../projectGraph/indexModel';
import {
  fileInScope,
  findFileForBase,
  findFileRelativeToProject,
  loadTsconfigs,
  loadWorkspaces,
  type TsconfigScope,
  type Workspace,
} from '../projectGraph/buildGraph';
import { noFileLocalContext, noSubmodule } from './defaults';
import { jsStringConstants } from '../analytics/sourceText';
import type { DecisionTable } from '../complexity';

/** Internal shape of TS handler's ProjectContext — accessed via cast
 *  inside this module only; opaque to callers. */
interface TsProjectContext {
  cwd: string;
  tsconfigs: TsconfigScope[];
  workspaces: Map<string, Workspace>;
  /** Workspace names sorted longest-first so `@org/foo/bar` matches
   *  `@org/foo` before `@org`. Cached here so resolveSpecifier doesn't
   *  re-sort on every call. */
  sortedWsNames: string[];
  /** Per-file lazy cache of `tsconfigs.filter(t => fileInScope(...))`
   *  — same file usually has many imports, all of which would
   *  otherwise re-run the same filter. Keyed by `fromFilePath`,
   *  filled on first lookup and reused for subsequent specs. */
  owningScopesCache: Map<string, TsconfigScope[]>;
}

// === Resolution helpers (used by resolveCall below) ===

/** Function-like kinds — what the call graph treats as nodes. */
function isFunctionLikeKind(k: IndexedSymbol['kind']): boolean {
  return k === 'function' || k === 'class' || k === 'method';
}

/** Bound on reexport / receiver chain depth — guards against cycles
 *  AND limits cost on pathological barrel structures. 5 hops is
 *  generous for real codebases. */
const REEXPORT_MAX_DEPTH = 5;

/** A wildcard conflict must propagate through outer barrels. Returning null
 * would let a later branch incorrectly turn that conflict into one valid edge. */
type ExportLookup = IndexedSymbol | 'ambiguous' | null;

/** Resolve only public names. Explicit exports override stars, default never
 * flows through a star, and duplicate paths to the same definition are harmless.
 * Keep traversal state per branch so a cycle cannot hide a sibling's export. */
function findExportedSymbol(
  file: IndexedFile,
  name: string,
  depth: number,
  visited: ReadonlySet<string>,
  allFiles: ReadonlyMap<string, IndexedFile>,
): ExportLookup {
  const key = JSON.stringify([file.path, name]);
  if (depth > REEXPORT_MAX_DEPTH || visited.has(key)) return null;
  const branch = new Set(visited).add(key);
  const follow = (binding: ImportBinding, importedName: string): ExportLookup => {
    const nextPath = file.resolvedImports.get(binding.specifier);
    const nextFile = nextPath && allFiles.get(nextPath);
    return nextFile ? findExportedSymbol(nextFile, importedName, depth + 1, branch, allFiles) : null;
  };

  const explicit = file.reexportsByLocalName.get(name);
  if (explicit && name !== '*') {
    if (explicit.specifier) return follow(explicit, explicit.importedName);
    const candidates = file.symbolsByName.get(explicit.importedName);
    let best: IndexedSymbol | null = null;
    for (const symbol of candidates ?? []) {
      if (symbol.qualifiedName.includes('>')) continue;
      if (!best || (isFunctionLikeKind(symbol.kind) && !isFunctionLikeKind(best.kind))
        || (symbol.kind === best.kind && symbol.endLine - symbol.startLine > best.endLine - best.startLine)) {
        best = symbol;
      }
    }
    if (best) return best;
    // `import { foo } from './a'; export { foo as bar }` forwards the import.
    const imported = file.bindingsByLocalName.get(explicit.importedName);
    return imported ? follow(imported, imported.importedName) : null;
  }
  if (name === 'default') return null;
  let found: IndexedSymbol | null = null;
  for (const binding of file.importBindings) {
    if (!binding.isReexport || binding.localName !== '*' || binding.importedName !== '*') continue;
    const result = follow(binding, name);
    if (result === 'ambiguous') return result;
    if (!result) continue;
    if (found && (found.filePath !== result.filePath || found.qualifiedName !== result.qualifiedName)) return 'ambiguous';
    found = result;
  }
  return found;
}

/** The definition `name` refers to when imported from `file`: follows explicit
 *  forwards, renames and `export *` chains with the same rules as call resolution.
 *  'ambiguous' when two wildcard sources export different definitions. */
export function resolveExport(
  file: IndexedFile,
  name: string,
  allFiles: ReadonlyMap<string, IndexedFile>,
): IndexedSymbol | 'ambiguous' | null {
  return findExportedSymbol(file, name, 0, new Set<string>(), allFiles);
}

/** Resolve namespace members and methods on exported objects/classes through
 * the same export lookup as bare calls, including wildcard barrel chains. */
function findReceiverMethod(
  file: IndexedFile,
  receiverImportedName: string,
  methodName: string,
  depth: number,
  visited: ReadonlySet<string>,
  allFiles: ReadonlyMap<string, IndexedFile>,
): IndexedSymbol | null {
  if (depth > REEXPORT_MAX_DEPTH) return null;
  if (receiverImportedName === '*') {
    const symbol = findExportedSymbol(file, methodName, depth, visited, allFiles);
    return symbol && symbol !== 'ambiguous' && isFunctionLikeKind(symbol.kind) ? symbol : null;
  }
  const key = JSON.stringify([file.path, receiverImportedName, methodName]);
  if (visited.has(key)) return null;
  const branch = new Set(visited).add(key);
  const reexport = file.reexportsByLocalName.get(receiverImportedName);
  if (reexport?.specifier && reexport.importedName === '*') {
    const nextPath = file.resolvedImports.get(reexport.specifier);
    const nextFile = nextPath && allFiles.get(nextPath);
    return nextFile ? findReceiverMethod(nextFile, '*', methodName, depth + 1, branch, allFiles) : null;
  }
  const receiver = findExportedSymbol(file, receiverImportedName, depth, branch, allFiles);
  if (!receiver || receiver === 'ambiguous') return null;
  const owner = allFiles.get(receiver.filePath);
  const member = owner?.symbolsByQname.get(qualify(receiver.qualifiedName, methodName));
  return member && isFunctionLikeKind(member.kind) ? member : null;
}

/** Cyclomatic-complexity decision points, shared by TS / TSX / JS. */
const JS_TS_DECISIONS: DecisionTable = {
  nodes: new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement', 'do_statement', 'switch_case', 'catch_clause', 'ternary_expression']),
  binary: { type: 'binary_expression', operators: new Set(['&&', '||', '??']) },
};

/** Build a TS-family handler for one grammar id + extension set.
 *  Same handler logic, three registrations (typescript / tsx / javascript). */
function makeTsFamilyHandler(
  grammarId: GrammarId,
  extensions: readonly string[],
): LanguageHandler {
  return {
    grammarId,
    extensions,
    decisions: JS_TS_DECISIONS,

    fileLocalContext: noFileLocalContext,

    exportedDefinition(file, name, allFiles) {
      const found = resolveExport(file, name, allFiles);
      return found && found !== 'ambiguous' ? found : null;
    },

    submoduleSpecifier: noSubmodule,

    moduleStringConstants: jsStringConstants,

    extractSymbols(root: Node, _source: string): ExtractedSymbol[] {
      return extractSymbolsFromTree(root);
    },

    extractImports(root: Node): ImportExtraction {
      // Three legacy extractors combined into one ImportExtraction:
      //   - walkForJsTsImports → spec strings (file-graph layer;
      //     includes side-effect / dynamic / require imports)
      //   - extractImportBindings  → regular per-name bindings
      //   - extractReexports       → reexport bindings (same shape, with
      //                              `isReexport: true`); concatenated
      //                              after baseBindings into the same
      //                              flat array. The resolver filters
      //                              by `b.isReexport` when it needs
      //                              barrel-chain semantics.
      const specs = walkForJsTsImports(root);
      const baseBindings = extractImportBindings(root);
      const reexportBindings = extractReexports(root);
      return {
        specs,
        bindings: [...baseBindings, ...reexportBindings],
      };
    },

    extractCallSites(
      root: Node,
      _symbols: IndexedSymbol[],
    ): RawCall[] {
      // The legacy extractor doesn't need the symbol list — call-to-
      // caller attribution is done LATER inside the codeIndex
      // resolution pass (`findEnclosingFlat`). The interface accepts
      // `symbols` for handler implementations that DO want to attribute
      // at extraction time; the TS implementation ignores it.
      return extractRawCalls(root);
    },

    // ----------------------------------------------------------------
    // Project context — loads tsconfig path aliases + workspace
    // packages so resolveSpecifier can match aliased imports
    // (`@/foo`, `@org/auth`) without re-reading filesystem on every
    // resolve. Async because both loaders read JSON files.
    // ----------------------------------------------------------------

    async buildProjectContext(
      cwd: string,
      fileSet: ReadonlySet<string>,
      files?: ProjectContextFiles,
    ): Promise<ProjectContext> {
      // loadWorkspaces wants a mutable Set; the contract gives us a
      // ReadonlySet. Copy to satisfy the type — workspaces detection
      // doesn't mutate, the type is just stricter than the impl.
      const mutableFileSet = new Set(fileSet);
      const tsconfigs = await loadTsconfigs(cwd, files);
      const workspaces = await loadWorkspaces(cwd, mutableFileSet, files);
      const sortedWsNames = [...workspaces.keys()].sort(
        (a, b) => b.length - a.length,
      );
      const ctx: TsProjectContext = {
        cwd,
        tsconfigs,
        workspaces,
        sortedWsNames,
        owningScopesCache: new Map(),
      };
      return ctx;
    },

    resolveSpecifier(
      spec: string,
      fromFilePath: string,
      ctx: ProjectContext,
      fileSet: ReadonlySet<string>,
    ): string | null {
      const c = ctx as TsProjectContext;
      // loadWorkspaces / findFileForBase / findFileRelativeToProject
      // expect a Set (originally written before the readonly contract).
      // Copy keeps the call shape stable; cheap relative to the cost
      // of the path operations.
      const mutableFileSet = fileSet as Set<string>;

      // Per-file owning tsconfig scopes. Cached on first lookup —
      // a file's owningScopes is fixed for the duration of one
      // index build and the same file usually triggers many
      // resolveSpecifier calls (one per import).
      let owningScopes = c.owningScopesCache.get(fromFilePath);
      if (!owningScopes) {
        owningScopes = c.tsconfigs.filter((t) =>
          fileInScope(fromFilePath, t.scope),
        );
        c.owningScopesCache.set(fromFilePath, owningScopes);
      }

      // Relative path: `./foo`, `../bar`. Resolve against the file's
      // own directory.
      if (spec.startsWith('./') || spec.startsWith('../')) {
        return findFileForBase(
          path.resolve(c.cwd, path.dirname(fromFilePath), spec),
          c.cwd,
          mutableFileSet,
        );
      }
      // Project-absolute (rare in TS but valid): `/foo` → `<cwd>/foo`.
      if (spec.startsWith('/')) {
        return findFileForBase(
          path.resolve(c.cwd, spec.slice(1)),
          c.cwd,
          mutableFileSet,
        );
      }
      // Aliased import — walk owning tsconfig scopes deepest-first so
      // a more-specific scope wins. Within each scope, longest-prefix
      // alias wins (so `@/lib/foo` matches `@/lib` over `@/`).
      // Sort lives on the scope itself (precomputed in loadTsconfigs);
      // we just `find` here.
      for (const ts of owningScopes) {
        const hit = ts.sortedAliases.find(
          ([prefix]) => spec === prefix || spec.startsWith(prefix + '/'),
        );
        if (!hit) continue;
        const [prefix, target] = hit;
        const remainder = spec === prefix ? '' : spec.slice(prefix.length + 1);
        const r = findFileForBase(
          path.resolve(c.cwd, target, remainder),
          c.cwd,
          mutableFileSet,
        );
        if (r) return r;
      }
      // Workspace package — `@org/foo` → `packages/foo/<entry or subpath>`.
      // Workspace names are pre-sorted longest-first in the context.
      for (const pkgName of c.sortedWsNames) {
        if (spec !== pkgName && !spec.startsWith(pkgName + '/')) continue;
        const ws = c.workspaces.get(pkgName)!;
        if (spec === pkgName) return ws.entryFile;
        const subpath = spec.slice(pkgName.length + 1);
        return (
          findFileRelativeToProject(
            path.posix.join(ws.dir, subpath),
            mutableFileSet,
          ) ??
          findFileRelativeToProject(
            path.posix.join(ws.dir, 'src', subpath),
            mutableFileSet,
          )
        );
      }
      return null;
    },

    resolveCall(call, from, fromFile, allFiles, ctx): CallResolution[] {
      // No self-loops (every handler's convention): the rule for the call form
      // picks the target first, then a call that lands on its own caller is
      // dropped. Filtering the caller out before picking would let a recursive
      // `this.m()` fall back to guesses at other classes' `m`.
      return resolveCallForm(call, from, fromFile, allFiles, ctx).filter(r => !(
        r.kind === 'symbol' && r.addr.filePath === from.filePath && r.addr.qualifiedName === from.qualifiedName
      ));
    },
  };
}

// === Three registrations (handler logic shared, extensions differ) ===

/** The rule for each call form (see resolveCall), before self-calls are dropped. */
function resolveCallForm(
  call: RawCall,
  from: IndexedSymbol,
  fromFile: IndexedFile,
  allFiles: ReadonlyMap<string, IndexedFile>,
  _ctx: ProjectContext,
): CallResolution[] {
  // W1's precondition: bindings must be readable from the source. Inside
  // `with` or a function calling eval they are not — whatever the call
  // resolves to is a guess.
  // Likewise when the name or member the call goes through is written in the
  // file: it may not hold the declaration when the call runs.
  if (call.dynamicScope || call.written) {
    const { dynamicScope: _dynamic, written: _written, ...readable } = call;
    return resolveCallForm(readable, from, fromFile, allFiles, _ctx)
      .map(r => (r.kind === 'symbol' ? { ...r, byName: true as const } : r));
  }
  // Receiver-based path: `obj.method()` where `obj` is an import.
  // Tier 1 + Tier 2 of the legacy resolver — emits ONE outcome:
  //   - target found       → ['symbol']
  //   - receiver resolves but method missing → ['method-unresolved']
  //   - receiver isn't a project import (local var / external)
  //                        → []  (drop; we don't double-count)
  // W3: an import receiver is exact only unshadowed and one level deep; a
  // deeper chain or a local of that name is a receiver of unknown type (CR3).
  const local = (fromFile.symbolsByName.get(call.calleeName) ?? [])
    .filter(s => isFunctionLikeKind(s.kind));
  const toSymbol = (s: IndexedSymbol, byName = false): CallResolution => ({
    kind: 'symbol',
    addr: { filePath: s.filePath, qualifiedName: s.qualifiedName },
    ...(byName ? { byName: true as const } : {}),
  });
  const methodsNamed = () => local.filter(s => s.kind === 'method');
  if (call.receiverName) {
    // An identifier-rooted receiver: what its root is bound to decides the rule.
    //   global (declared nowhere here: `JSON`, `console`) → its methods are not this file's: no edge;
    //   an unshadowed import, one level deep (`imp.m()`) → W3, exact;
    //   a local, a module-level value, a deeper chain → type unknown: CR3 guesses.
    const recvBinding = call.receiverShadowed ? undefined : fromFile.bindingsByLocalName.get(call.receiverName);
    const moduleLevel = (fromFile.symbolsByName.get(call.receiverName) ?? []).some(s => !s.qualifiedName.includes('>'));
    if (!call.receiverShadowed && !recvBinding && !moduleLevel) return [];
    if (!recvBinding || (call.receiverDepth ?? 1) !== 1) return methodsNamed().map(s => toSymbol(s, true));
    const recvFilePath = fromFile.resolvedImports.get(recvBinding.specifier);
    // External package — already surfaced via the bare-name path's
    // EXT pin emission upstream; don't double-count here.
    if (!recvFilePath) return [];
    const recvTarget = allFiles.get(recvFilePath);
    if (!recvTarget) return [];
    const sym = findReceiverMethod(
      recvTarget,
      recvBinding.importedName,
      call.calleeName,
      0,
      new Set<string>(),
      allFiles,
    );
    if (sym) {
      // A class receiver reaches its static members; an instance member through
      // the class itself is not provable (W3 holds for the static side only).
      const parentQname = sym.qualifiedName.slice(0, Math.max(0, sym.qualifiedName.lastIndexOf('>')));
      const parent = parentQname ? allFiles.get(sym.filePath)?.symbolsByQname.get(parentQname) : undefined;
      return [toSymbol(sym, parent?.kind === 'class' && !sym.static)];
    }
    // Receiver is a real project import but the method itself
    // didn't resolve — visibility-only METHOD pin.
    return [
      {
        kind: 'method-unresolved',
        receiverName: call.receiverName,
        methodName: call.calleeName,
      },
    ];
  }

  // Local calls: one rule per call form (see RawCall.receiverKind).
  //   CR1 bare `m()`      — functions in scope only; JS has no implicit
  //                          `this`, so never a method. No local function →
  //                          fall through to the import path below.
  //   CR2 `this.m()`      — the enclosing class / object's own `m`, exact.
  //   CR3 `super.m()`, `this.x.m()`, `make().m()` — the receiver's type is
  //                          unknown: every method named `m` here, byName.
  if (call.receiverKind === 'this') {
    // W2: `this` bound (per the syntax tree) to an indexed owner that has m on
    // the same side (static `this` → static m, instance `this` → instance m) →
    // exact. Otherwise the owner or side is unknown here: same-named methods, as guesses.
    const own = call.thisOwner
      ? local.find(s => s.qualifiedName === `${call.thisOwner}>${call.calleeName}` && s.kind === 'method'
        && Boolean(s.static) === Boolean(call.thisStatic))
      : undefined;
    return own ? [toSymbol(own)] : methodsNamed().map(s => toSymbol(s, true));
  }
  if (call.receiverKind) {
    // CR3: super.m(), this.x.m(), make().m().
    const enclosing = from.qualifiedName.split('>')[0];
    return methodsNamed()
      .filter(s => !(call.receiverKind === 'super' && s.qualifiedName.startsWith(`${enclosing}>`)))
      .map(s => toSymbol(s, true));
  }
  // CR1: a local binding (parameter, local variable, inner function …)
  // shadows both the file-level function and the import of that name.
  if (call.shadowed) return [];
  const functions = local.filter(s => s.kind !== 'method');
  if (functions.length > 0) return functions.map(s => toSymbol(s));

  // Import-resolved cross-file path. bindingsByLocalName
  // already filters out reexports (they don't introduce a
  // local name).
  const binding = fromFile.bindingsByLocalName.get(call.calleeName);
  if (!binding) return [];
  const targetFile = fromFile.resolvedImports.get(binding.specifier);
  if (!targetFile) {
    // Spec didn't resolve — external package call.
    return [
      {
        kind: 'external',
        name: binding.importedName,
        packageSpec: binding.specifier,
      },
    ];
  }
  const target = allFiles.get(targetFile);
  if (!target) return [];
  // findExportedSymbol: barrel-aware lookup. If `target` has a
  // direct symbol with the imported name, use it; else walk
  // `target.reexports` chain to the real definition.
  const sym = findExportedSymbol(
    target,
    binding.importedName,
    0,
    new Set<string>(),
    allFiles,
  );
  if (!sym || sym === 'ambiguous' || !isFunctionLikeKind(sym.kind)) return [];
  return [
    {
      kind: 'symbol',
      addr: { filePath: sym.filePath, qualifiedName: sym.qualifiedName },
    },
  ];
}

export const typescriptHandler = makeTsFamilyHandler('typescript', ['.ts']);
export const tsxHandler = makeTsFamilyHandler('tsx', ['.tsx', '.jsx']);
export const javascriptHandler = makeTsFamilyHandler('javascript', [
  '.js',
  '.mjs',
  '.cjs',
]);
