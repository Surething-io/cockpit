/**
 * Constraint: ExplorerClientNeverImportsServer (boundary, L1 static).
 *
 * In @cockpit/feature-explorer, browser code never imports from `src/server/`
 * — not even a type. What both sides need lives in a place made for both:
 *   - `src/contract/` — wire types of the HTTP endpoints (types only);
 *   - `src/common/`   — code both sides RUN: the symbol model and tree-sitter
 *                       symbol / call extraction (`common/syntax/`, used by
 *                       the browser block diff and the server index), the
 *                       LSP language choice.
 * And those two shared places themselves import neither `src/server/` nor
 * Node built-ins, so whatever the browser pulls in through them stays
 * browser-safe.
 *
 * Why: the browser block diff and the file browser imported five modules from
 * `server/codeMap` (and the LSP client one from `server/lsp`). Nothing marked
 * which server files were browser-safe, so the safety held only while nobody
 * added a Node import to one of them; an earlier one already had to be moved out for exactly that (`FUNCTION_LIKE_KINDS`,
 * which `codeIndex.ts`'s `node:fs` would have dragged into the bundle).
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const PKG = 'packages/feature/explorer/src';
const BROWSER_SIDE = ['client', 'common', 'contract', 'standalone'];
const SHARED = ['common', 'contract'];

function* sourceFiles(dir: string): Generator<string> {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) yield* sourceFiles(abs);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) yield abs;
  }
}

/** Every module specifier a file imports or re-exports (static and dynamic). */
function specifiers(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/(?:^|\s)(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of source.matchAll(/(?:^|[^\w.])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  for (const m of source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push(m[1]);
  return out;
}

/** Whether `spec`, imported from `file`, lands in the package's `src/server/`. */
function reachesServer(file: string, spec: string): boolean {
  if (spec.startsWith('@cockpit/feature-explorer/server')) return true;
  if (!spec.startsWith('.')) return false;
  const target = relative(join(ROOT, PKG), join(file, '..', spec));
  return target === 'server' || target.startsWith('server/');
}

const isNodeBuiltin = (spec: string) => spec.startsWith('node:') || ['fs', 'path', 'os', 'child_process', 'crypto', 'url', 'util'].includes(spec.split('/')[0]);

describe('ExplorerClientNeverImportsServer', () => {
  it('browser-side code imports nothing from src/server', () => {
    const offenders: string[] = [];
    for (const dir of BROWSER_SIDE) {
      for (const abs of sourceFiles(join(ROOT, PKG, dir))) {
        for (const spec of specifiers(readFileSync(abs, 'utf8'))) {
          if (reachesServer(abs, spec)) offenders.push(`${relative(ROOT, abs)} → ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the shared places import no Node built-in', () => {
    const offenders: string[] = [];
    for (const dir of SHARED) {
      for (const abs of sourceFiles(join(ROOT, PKG, dir))) {
        for (const spec of specifiers(readFileSync(abs, 'utf8'))) {
          if (isNodeBuiltin(spec)) offenders.push(`${relative(ROOT, abs)} → ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
