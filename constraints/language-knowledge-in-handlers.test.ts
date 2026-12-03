/**
 * Constraint: LanguageKnowledgeInHandlers (evolution, L1 static).
 *
 * Everything the server-side code graph knows about one language lives in that
 * language's `LanguageHandler` (codeMap/handlers/<lang>.ts). Adding a language
 * is: write the handler, register it in handlers/index.ts, and list its grammar
 * in common/syntax/languageMap.ts (the browser-side map, which also decides the bundled
 * `.wasm`). Nothing else may name a language.
 *
 * Why: a new language used to touch seven or eight places (a second
 * extension switch, a second grammar union, complexity tables, a Go special
 * case in the file-local projection, TS / Python branches in the maps), and
 * a missed one degrades silently: no error, just missing edges or metrics.
 *
 * Exception: common/syntax/extractSymbols.ts is also the BROWSER's symbol
 * extractor (block diff, no handlers there), so it may branch on the grammar it
 * is given.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { describe, expect, it } from 'vitest';
import '../packages/feature/explorer/src/server/codeMap/handlers';
import { registeredHandlers } from '../packages/feature/explorer/src/server/codeMap/handlers/registry';
import { grammarForPath, SUPPORTED_GRAMMARS } from '../packages/feature/explorer/src/common/syntax/languageMap';

const ROOT = join(__dirname, '..');
const SCAN = [
  'packages/feature/explorer/src/server/codeMap',
  'packages/feature/explorer/src/server/api/projectGraph',
  'packages/feature/explorer/src/common/syntax',
];
const ALLOWED = [
  'packages/feature/explorer/src/server/codeMap/handlers/',
  'packages/feature/explorer/src/common/syntax/languageMap.ts',
  'packages/feature/explorer/src/common/syntax/extractSymbols.ts',
];
const IDS = [...SUPPORTED_GRAMMARS].join('|');
// A grammar id as a string literal, or as an object-literal key (`python: {`).
const NAMES_A_LANGUAGE = new RegExp(`(['"\`])(?:${IDS})\\1|^\\s*(?:${IDS})\\s*:`);

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) yield* sourceFiles(abs);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) yield abs;
  }
}

describe('LanguageKnowledgeInHandlers', () => {
  it('no code outside the handlers names a language', () => {
    const offenders: string[] = [];
    for (const dir of SCAN) {
      for (const abs of sourceFiles(join(ROOT, dir))) {
        const rel = relative(ROOT, abs).split(sep).join('/'); // ALLOWED is '/'-separated
        if (ALLOWED.some(a => rel.startsWith(a))) continue;
        readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
          const t = line.trimStart();
          if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
          if (NAMES_A_LANGUAGE.test(line)) offenders.push(`${rel}:${i + 1}: ${t}`);
        });
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the browser maps every extension a handler claims to that handler\'s grammar', () => {
    const handlers = registeredHandlers();
    expect(handlers.length).toBeGreaterThan(0);
    for (const h of handlers) {
      expect(SUPPORTED_GRAMMARS.has(h.grammarId), h.grammarId).toBe(true);
      for (const ext of h.extensions) expect(grammarForPath(`file${ext}`), ext).toBe(h.grammarId);
    }
  });

  it('every supported grammar ships its wasm', () => {
    for (const id of SUPPORTED_GRAMMARS) {
      expect(existsSync(join(ROOT, 'public/tree-sitter', `tree-sitter-${id}.wasm`)), id).toBe(true);
    }
  });
});
