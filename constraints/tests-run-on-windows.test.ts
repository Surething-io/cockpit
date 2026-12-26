/**
 * Constraint: TestsRunOnWindows (invariant, L3).
 *
 * Mistakes that pass on macOS and fail only in the Windows CI job are reported here:
 * - a permission-bit assertion (`stat.mode & 0o777`) without a win32 guard: Windows has no such bits;
 * - starting a program by a fixed POSIX path (`/bin/sh`) without a win32 guard;
 * - importing a script that starts with `#!`: checked out with CRLF, Vite fails to parse it;
 * - a file or directory name Windows does not allow (refused while tests run, windowsFileNames.ts).
 * And one that fails on slow runners of any system:
 * - a browser test that deletes its directory without `maxRetries`: Chrome's child processes
 *   may still be writing there after it has exited.
 *
 * Why: between September and December 2026 the Windows job alone failed 27 of 58 recorded
 * red CI runs, repeatedly for these reasons, each found ten minutes after the push.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { ROOT } from './cliHarness';
import { windowsRefuses } from './windowsFileNames';

const SELF = 'constraints/tests-run-on-windows.test.ts';
const STARTS_A_PROGRAM = /^(spawn|spawnSync|execFile|execFileSync)$/;
const DELETES = /^(rm|rmSync)$/;

/** The text of a file a test imports by relative path; empty when there is no such file. */
const importedText = (name: string, specifier: string): string => {
  try { return readFileSync(join(ROOT, dirname(name), specifier), 'utf8'); } catch { return ''; }
};

/** `line: problem` for every mistake in one test file. */
function problems(source: string, name = 'x.test.ts', imported = importedText): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const browserTest = /\b(captureBrowserDom\(|findBrowser\(\))/.test(source);
  const found: string[] = [];
  const report = (node: ts.Node, what: string) => found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${what}`);

  // Names whose value depends on the platform, and helpers that return permission bits.
  const platformNames = new Set<string>();
  const modeNames = new Set<string>();
  const readsMode = (node: ts.Node): boolean =>
    (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandToken && /\.mode$/.test(node.left.getText()))
    || (ts.isIdentifier(node) && modeNames.has(node.text))
    || !!ts.forEachChild(node, (child) => readsMode(child) || undefined);
  const aboutPlatform = (node: ts.Node): boolean =>
    /process\.platform/.test(node.getText()) || [...node.getText().matchAll(/[A-Za-z_$][\w$]*/g)].some(([word]) => platformNames.has(word));
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const { initializer } = node;
      if (/process\.platform/.test(initializer.getText()) && !ts.isFunctionLike(initializer)) platformNames.add(node.name.text);
      if (ts.isArrowFunction(initializer) && !ts.isBlock(initializer.body) && readsMode(initializer.body)) modeNames.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);

  /** Inside `if (platform)`, `platform && …`, `it.skipIf(platform)(…)`, or after `if (platform) return`. */
  const guarded = (node: ts.Node): boolean => {
    for (let at = node; at.parent; at = at.parent) {
      const { parent } = at;
      if ((ts.isIfStatement(parent) && at !== parent.expression && aboutPlatform(parent.expression))
        || (ts.isConditionalExpression(parent) && at !== parent.condition && aboutPlatform(parent.condition))
        || (ts.isBinaryExpression(parent) && at === parent.right && aboutPlatform(parent.left))
        || (ts.isCallExpression(parent) && at !== parent.expression && /\.(skipIf|runIf)\(/.test(parent.expression.getText()) && aboutPlatform(parent.expression))) return true;
      if (ts.isBlock(parent) && parent.statements.some((s) => s.pos < at.pos && ts.isIfStatement(s) && aboutPlatform(s.expression)
        && /^\{?\s*(return|ctx\.skip|context\.skip)\b/.test(s.thenStatement.getText()))) return true;
    }
    return false;
  };

  const visit = (node: ts.Node): void => {
    const specifier = ts.isImportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier) && specifier.text.startsWith('.') && imported(name, specifier.text).startsWith('#!')) {
      report(node, `${specifier.text} starts with #!, which fails to parse when checked out with CRLF; remove that line or move the code to a module`);
    }
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
      if (callee === 'expect' && node.arguments[0] && readsMode(node.arguments[0])) {
        let assertion: ts.Node = node;
        while (ts.isPropertyAccessExpression(assertion.parent) || ts.isCallExpression(assertion.parent) && assertion.parent.expression === assertion) assertion = assertion.parent;
        if (!aboutPlatform(assertion) && !guarded(node)) report(node, 'permission bits do not exist on Windows; guard the assertion with process.platform');
      }
      const first = node.arguments[0];
      if (STARTS_A_PROGRAM.test(callee) && first && ts.isStringLiteralLike(first) && /^\/(usr\/)?s?bin\//.test(first.text) && !guarded(node)) {
        report(node, `${first.text} does not exist on Windows; skip the test there or start process.execPath`);
      }
      const options = node.arguments[1]?.getText() ?? '';
      if (browserTest && DELETES.test(callee) && /recursive:\s*true/.test(options) && !/maxRetries/.test(options)) {
        report(node, 'Chrome may still be writing here; delete with { maxRetries: 5, retryDelay: 100 }');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const dir = mkdtempSync(join(tmpdir(), 'windows-tests-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('TestsRunOnWindows', () => {
  it('no test makes a mistake that only Windows or a slow runner shows', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.test.ts', '*.test.tsx', '*.test.mjs'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n').filter((f) => f && f !== SELF && !f.startsWith('website/'));
    const read = (f: string) => { try { return readFileSync(join(ROOT, f), 'utf8'); } catch { return ''; } }; // deleted, not committed yet
    expect(files.length).toBeGreaterThan(400);
    expect(files.flatMap((f) => problems(read(f), f).map((p) => `${f}:${p}`))).toEqual([]);
  });

  it('finds permission bits asserted on every platform', () => {
    expect(problems('expect(statSync(p).mode & 0o777).toBe(0o600);')).toHaveLength(1);
    expect(problems('const bits = (p) => statSync(p).mode & 0o077;\nexpect(bits(p)).toBe(0);')).toHaveLength(1);
    for (const fine of [
      "if (process.platform !== 'win32') expect(statSync(p).mode & 0o777).toBe(0o600);",
      "const posix = process.platform !== 'win32';\nit.skipIf(!posix)('x', () => { expect(statSync(p).mode & 0o777).toBe(0o600); });",
      "const want = process.platform === 'win32' ? 0o666 : 0o600;\nexpect(statSync(p).mode & 0o777).toBe(want);",
      "it('x', () => { if (process.platform === 'win32') return; expect(statSync(p).mode & 0o777).toBe(0o600); });",
      "expect(owner.mode).toBe('free');",
    ]) expect(problems(fine), fine).toEqual([]);
  });

  it('finds programs started by a POSIX path', () => {
    expect(problems("spawnSync('/bin/sh', ['-c', 'ls']);")).toHaveLength(1);
    expect(problems("cp.execFileSync('/usr/bin/env', []);")).toHaveLength(1);
    expect(problems("spawnSync(process.execPath, []);")).toEqual([]);
    expect(problems("it.runIf(process.platform === 'darwin')('x', () => { spawnSync('/usr/bin/ditto', []); });")).toEqual([]);
    expect(problems("describe.skipIf(process.platform === 'win32')('x', () => { spawnSync('/bin/sh', []); });")).toEqual([]);
  });

  it('finds an import of a script that starts with #!', () => {
    const script = () => '#!/usr/bin/env node\nexport const a = 1;';
    expect(problems("import { a } from '../scripts/a.mjs';", 'x.test.ts', script)).toHaveLength(1);
    expect(problems("const { a } = await import('./a.mjs');", 'x.test.ts', script)).toHaveLength(1);
    expect(problems("import { a } from './a.mjs';", 'x.test.ts', () => 'export const a = 1;')).toEqual([]);
  });

  it('finds a browser test that deletes its directory in one attempt', () => {
    expect(problems('await captureBrowserDom(b, d);\nawait rm(d, { recursive: true, force: true });')).toHaveLength(1);
    expect(problems('await captureBrowserDom(b, d);\nawait rm(d, { recursive: true, force: true, maxRetries: 5 });')).toEqual([]);
    expect(problems('await rm(d, { recursive: true, force: true });')).toEqual([]);
  });

  it('knows the names Windows refuses', () => {
    for (const name of ['title-{"isMeta":true}.jsonl', 'a:b', 'line\nbreak', 'what?', 'a\\b', 'dot.', 'space ']) expect(windowsRefuses(`ok/${name}`), name).toBe(name);
    for (const path of ['a/b.txt', '.cockpit/x', '../x', 'image #1%.png', '截图 with space.png']) expect(windowsRefuses(path), path).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('refuses those names through every way tests create files', async () => {
    const bad = join(dir, 'a"b');
    expect(() => writeFileSync(bad, '')).toThrow('Windows does not allow');
    expect(() => mkdirSync(bad)).toThrow('Windows does not allow');
    await expect(writeFile(bad, '')).rejects.toThrow('Windows does not allow');
    await expect(mkdir(bad)).rejects.toThrow('Windows does not allow');
  });
});
