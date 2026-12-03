/**
 * The public API of each module, as the rest of the project uses it: the names
 * other modules import or re-export from it (`export *` counts as the whole
 * module), each with its definition site and how many files import it. Import statements alone settle this — no call graph.
 *
 * "Public" is measured, not declared: an export nobody outside imports is not
 * listed, and a name imported from outside that its language marks private
 * (`_name`) is flagged — a lead for a leaked internal.
 */
import type { CodeIndex, IndexedFile, IndexedSymbol } from '../projectGraph/indexModel';
import { resolveExport } from '../handlers/typescript';
import { pythonSubmoduleSpec } from '../projectGraph/extractImports';

export interface ApiSymbol {
  /** The name as imported: an export name, `default`, or `*` for the whole module. */
  name: string;
  /** The file the importers name (a barrel, for re-exported names). */
  file: string;
  /** Where it is defined (`file#qname`) when the index resolves it. */
  fn?: string;
  declLine?: number;
  kind: string;
  /** Distinct importing files outside the module. */
  importers: number;
  /** Named private by its language's convention (`_name`, not `__dunder__`). */
  private?: true;
}

export interface ModuleApi {
  module: string;
  /** Names imported from outside (= `symbols.length`). */
  total: number;
  /** Every one, most imported first; markdown shows the first few. */
  symbols: ApiSymbol[];
}
const TS_FAMILY = new Set(['typescript', 'tsx', 'javascript']);
/** Code-point order: deterministic in every locale. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function definition(target: IndexedFile, name: string, index: CodeIndex): IndexedSymbol | null {
  if (TS_FAMILY.has(target.language)) {
    const found = resolveExport(target, name, index.files);
    return found && found !== 'ambiguous' ? found : null;
  }
  const own = target.symbolsByQname.get(name);
  return own && !own.qualifiedName.includes('>') ? own : null;
}

/** Public API per module of the scope. `moduleOf` covers the scope's files only;
 *  importers are any indexed file outside the target's module, minus `excluded`. */
export function publicApi(
  index: CodeIndex,
  moduleOf: ReadonlyMap<string, string>,
  excluded: (filePath: string) => boolean,
): ModuleApi[] {
  const byKey = new Map<string, { module: string; symbol: Omit<ApiSymbol, 'importers'>; importers: Set<string> }>();
  for (const importer of index.files.values()) {
    if (excluded(importer.path)) continue;
    const from = moduleOf.get(importer.path);
    // Imports and re-exports alike: `export { X } from '../a'` in another module
    // (a Next.js route shim, a barrel) consumes X as much as an import does.
    // A file's own exports carry no specifier and resolve to nothing here.
    for (const b of importer.importBindings) {
      let target = importer.resolvedImports.get(b.specifier);
      let name = b.importedName;
      let file = target ? index.files.get(target) : undefined;
      let def = file && name !== '*' ? definition(file, name, index) : null;
      if (def && excluded(def.filePath)) def = null;
      // Python `from pkg import mod`: the name is a submodule, imported whole.
      if (!def && importer.language === 'python' && name !== '*') {
        const sub = importer.resolvedImports.get(pythonSubmoduleSpec(b.specifier, name));
        if (sub) { target = sub; file = index.files.get(sub); name = '*'; }
      }
      if (!target || !file || excluded(target)) continue;
      const owner = moduleOf.get(target);
      if (owner === undefined || owner === from) continue;
      const key = `${target}\0${name}`;
      let entry = byKey.get(key);
      if (!entry) {
        const isPrivate = /^_(?!_.*__$)/.test(name);
        entry = {
          module: owner,
          symbol: {
            name, file: target, kind: name === '*' ? 'module' : def?.kind ?? 'unknown',
            ...(def ? { fn: `${def.filePath}#${def.qualifiedName}`, declLine: def.declLine } : {}),
            ...(isPrivate ? { private: true as const } : {}),
          },
          importers: new Set(),
        };
        byKey.set(key, entry);
      }
      entry.importers.add(importer.path);
    }
  }
  const byModule = new Map<string, ApiSymbol[]>();
  for (const { module, symbol, importers } of byKey.values()) {
    let list = byModule.get(module);
    if (!list) { list = []; byModule.set(module, list); }
    list.push({ ...symbol, importers: importers.size });
  }
  const weight = (list: ApiSymbol[]) => list.reduce((n, s) => n + s.importers, 0);
  return [...byModule]
    .map(([module, list]) => ({
      module,
      total: list.length,
      symbols: list.sort((a, b) => b.importers - a.importers || byCode(a.file, b.file) || byCode(a.name, b.name)),
      weight: weight(list),
    }))
    .sort((a, b) => b.weight - a.weight || byCode(a.module, b.module))
    .map(({ weight: _w, ...m }) => m);
}
