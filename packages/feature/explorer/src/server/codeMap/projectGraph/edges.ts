/**
 * File-level import and call edges for one directory, in every language the
 * index parses (TS / JS / Python / Go / Rust). The raw material for an
 * architecture map: which files a scope imports, who imports it from outside,
 * and which functions call which across files. Facts only — no layering.
 */
import { relativeQueryPath } from './queryFilters';
import { isTestFile } from './testFiles';
import type { CodeIndex } from './codeIndex';

export interface EdgesOptions {
  /** Project-relative directory; '' = whole project. */
  directory: string;
  excludeTests: boolean;
}

export interface EdgesFile {
  path: string;
  language: string;
  /** Project files this file imports (resolved). */
  imports: string[];
  /** Project files importing this one from outside the directory. */
  importedFromOutside: string[];
  functions: Array<{ qualifiedName: string; kind: string; declLine: number; startLine: number; endLine: number; complexity?: number }>;
  /** Calls made by this file's functions: cross-file and within the file (toFile = path). */
  calls: Array<{ from: string; toFile: string; to: string; lines: number[] }>;
}

export interface EdgesResponse {
  directory: string;
  files: EdgesFile[];
}

export function parseEdgesOptions(params: URLSearchParams): EdgesOptions {
  return {
    directory: relativeQueryPath(params.get('path') ?? '.', 'path'),
    excludeTests: params.get('excludeTests') !== 'false',
  };
}

export function edgesFromIndex(index: CodeIndex, options: EdgesOptions): EdgesResponse {
  const inDir = (p: string) => !options.directory || p === options.directory || p.startsWith(`${options.directory}/`);
  const files: EdgesFile[] = [];
  for (const [filePath, f] of index.files) {
    if (!inDir(filePath)) continue;
    if (options.excludeTests && isTestFile(filePath)) continue;
    files.push({
      path: filePath,
      language: f.language,
      imports: [...f.importedFiles].sort(),
      importedFromOutside: [...f.importedBy].filter(p => !inDir(p) && !(options.excludeTests && isTestFile(p))).sort(),
      functions: f.flatSymbols
        .filter(s => s.kind === 'function' || s.kind === 'method' || s.kind === 'class')
        .map(s => ({ qualifiedName: s.qualifiedName, kind: s.kind, declLine: s.declLine, startLine: s.startLine, endLine: s.endLine, ...(s.complexity !== undefined ? { complexity: s.complexity } : {}) })),
      calls: [
        ...f.intraCalls.map(c => ({ from: c.from, toFile: filePath, to: c.to, lines: c.lines })),
        ...f.outgoingCalls.map(c => ({ from: c.from, toFile: c.to.filePath, to: c.to.qualifiedName, lines: c.lines })),
      ],
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { directory: options.directory || '.', files };
}
