/**
 * File-level import and call edges for one directory, in every language the
 * index parses (TS / JS / Python / Go / Rust). The raw material for an
 * architecture map: which files a scope imports, who imports it from outside,
 * and which functions call which across files. Facts only — no layering.
 */
import { relativeQueryPath } from './queryFilters';
import { createTestScope, parseTestScope, type FilteredTests, type TestScopeOptions } from './testScope';
import type { CodeIndex } from './indexModel';

export interface EdgesOptions {
  /** Project-relative directory; '' = whole project. */
  directory: string;
  tests: TestScopeOptions;
}

export interface EdgesFile {
  path: string;
  language: string;
  /** Project files this file imports (resolved). */
  imports: string[];
  /** Project files importing this one from outside the directory. */
  importedFromOutside: string[];
  functions: Array<{ qualifiedName: string; kind: string; declLine: number; startLine: number; endLine: number; complexity?: number }>;
  /** Calls made by this file's functions: cross-file and within the file (toFile = path).
   *  `byName`: matched by name only, the receiver's type unknown — a lead, not a fact. */
  calls: Array<{ from: string; toFile: string; to: string; lines: number[]; byName?: true }>;
}

export interface EdgesResponse {
  directory: string;
  files: EdgesFile[];
  /** Files under `path` left out as tests (see testScope.ts). */
  filtered: FilteredTests;
}

export function parseEdgesOptions(params: URLSearchParams): EdgesOptions {
  return {
    directory: relativeQueryPath(params.get('path') ?? '.', 'path'),
    tests: parseTestScope(params),
  };
}

export function edgesFromIndex(index: CodeIndex, options: EdgesOptions): EdgesResponse {
  const inDir = (p: string) => !options.directory || p === options.directory || p.startsWith(`${options.directory}/`);
  const files: EdgesFile[] = [];
  const tests = createTestScope(options.tests);
  // A file the test policy leaves out is listed nowhere in the response (contract
  // C3): not as a scope file (counted in `filtered`) and not as the other end of
  // an import or call (not counted — it may lie outside the scope).
  const visible = (p: string) => !(options.tests.excludeTests && tests.isTest(p));
  for (const filePath of index.files.keys()) {
    if (!inDir(filePath)) continue;
    if (tests.skip(filePath)) continue;
    files.push(edgesFile(index, filePath, visible, p => !inDir(p)));
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { directory: options.directory || '.', files, filtered: tests.filtered() };
}

/** One file's edges — the single place every path in an edges response is
 *  produced, so `visible` (the test policy) covers all of them. `outside` picks
 *  the importers that lie outside the scope. */
function edgesFile(index: CodeIndex, filePath: string, visible: (p: string) => boolean, outside: (importer: string) => boolean): EdgesFile {
  const f = index.files.get(filePath)!;
  return {
    path: filePath,
    language: f.language,
    imports: [...f.importedFiles].filter(visible).sort(),
    importedFromOutside: [...f.importedBy].filter(p => outside(p) && visible(p)).sort(),
    functions: f.flatSymbols
      .filter(s => s.kind === 'function' || s.kind === 'method' || s.kind === 'class')
      .map(s => ({ qualifiedName: s.qualifiedName, kind: s.kind, declLine: s.declLine, startLine: s.startLine, endLine: s.endLine, ...(s.complexity !== undefined ? { complexity: s.complexity } : {}) })),
    calls: [
      ...f.intraCalls.map(c => ({ from: c.from, toFile: filePath, to: c.to, lines: c.lines, ...byName(c) })),
      ...f.outgoingCalls.filter(c => visible(c.to.filePath))
        .map(c => ({ from: c.from, toFile: c.to.filePath, to: c.to.qualifiedName, lines: c.lines, ...byName(c) })),
    ],
  };
}

const byName = (c: { byName?: true }) => (c.byName ? { byName: true as const } : {});

export interface CallTarget { to: string; byName?: true }

/** Call targets (`file#qualifiedName`) of one function anywhere in the project,
 *  cross-file and within its file — the whole-index view of `EdgesFile.calls`. */
export function callTargets(index: CodeIndex, fnKey: string): CallTarget[] {
  const hash = fnKey.indexOf('#');
  const file = index.files.get(fnKey.slice(0, hash));
  if (!file) return [];
  const from = fnKey.slice(hash + 1);
  return [
    ...file.outgoingCalls.filter(c => c.from === from).map(c => ({ to: `${c.to.filePath}#${c.to.qualifiedName}`, ...byName(c) })),
    ...file.intraCalls.filter(c => c.from === from).map(c => ({ to: `${file.path}#${c.to}`, ...byName(c) })),
  ];
}
