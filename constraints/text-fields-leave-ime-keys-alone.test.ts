/**
 * Constraint: TextFieldsLeaveImeKeysAlone (correctness, L1 static).
 *
 * While an input method (Chinese, Japanese, Korean) composes, Enter takes its candidate,
 * Escape drops it, Tab and the arrows move through it. A text field that acts on any of
 * them, and any handler at all that acts on Escape (a window's or a dialog's gets the key
 * from whatever field has the focus), asks `isImeKey` (shared/ui/src/imeKey.ts) first, and
 * nothing else reads the browser's composition signals: `isComposing` alone misses Safari.
 *
 * Why: some twenty fields each had their own check or none, so picking a candidate submitted
 * a half-typed name, jumped to the next match or chose the first row of a menu. With Enter
 * alone checked, Escape on a candidate still closed the comment box or stopped the reply.
 *
 * Checked: `onKeyDown` of every <input>/<textarea>, written inline or by name; a name not
 * declared in the file is looked up in the hooks. Out of scope: password fields (browsers
 * turn input methods off there) and Enter only acted on with Cmd/Ctrl.
 */
import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = process.env.CONSTRAINT_ROOT ?? join(__dirname, '..');
const HELPER = 'packages/shared/ui/src/imeKey.ts';

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'server') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(abs);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield abs;
  }
}

const files = [...sourceFiles(join(ROOT, 'packages'))].map((abs) => {
  const text = readFileSync(abs, 'utf8');
  return { path: relative(ROOT, abs).split('\\').join('/'), text };
}).filter((f) => /Enter|Escape|Tab|Arrow|omposing|229/.test(f.text));

const walk = (node: ts.Node, visit: (n: ts.Node) => void) => { visit(node); node.forEachChild((c) => walk(c, visit)); };
const parsed = files.map((f) => ({ ...f, source: ts.createSourceFile(f.path, f.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }));

function declarations(source: ts.SourceFile, name: string, before = Infinity): string[] {
  const found: string[] = [];
  walk(source, (n) => {
    if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.getText() === name && n.getStart() < before) found.push(n.getText());
  });
  return found;
}

/** Acts on Enter with no modifier required, and never asks isImeKey. */
const careless = (code: string) =>
  /['"]Enter['"]/.test(code) && !/isImeKey\(/.test(code)
  && !/\(e\.metaKey \|\| e\.ctrlKey\) && e\.key === 'Enter'|e\.key === 'Enter' && \(e\.metaKey \|\| e\.ctrlKey\)/.test(code);

/** Acts on Escape, Tab or an arrow before `if (isImeKey(e)) return`. */
const NAVIGATION = /\bkey\s*[!=]==\s*['"](?:Escape|Tab|Arrow\w+)['"]/;
const unasked = (code: string) => {
  const acts = code.search(NAVIGATION);
  const asks = code.search(/if \(isImeKey\(\w+\)/);
  return acts !== -1 && (asks === -1 || asks > acts);
};

describe('TextFieldsLeaveImeKeysAlone', () => {
  it('only the helper reads the composition signals of a key', () => {
    const readers = files.filter((f) => f.path !== HELPER && /\.isComposing\b|keyCode\s*===?\s*229/.test(f.text)).map((f) => f.path);
    expect(readers).toEqual([]);
  });

  it('every text field that acts on Enter, Escape, Tab or an arrow asks it', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const file of parsed) {
      walk(file.source, (n) => {
        if (!ts.isJsxSelfClosingElement(n) && !ts.isJsxOpeningElement(n)) return;
        if (!/^(input|textarea)$/.test(n.tagName.getText())) return;
        const attrs = n.attributes.properties.filter(ts.isJsxAttribute);
        if (attrs.some((a) => a.name.getText() === 'type' && /password/.test(a.initializer?.getText() ?? ''))) return;
        const handler = attrs.find((a) => a.name.getText() === 'onKeyDown')?.initializer;
        if (!handler || !ts.isJsxExpression(handler) || !handler.expression) return;
        const expr = handler.expression;
        let bodies = [expr.getText()];
        if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
          const name = ts.isIdentifier(expr) ? expr.text : expr.name.text;
          // Components in one file reuse names: the nearest one above is this field's.
          bodies = declarations(file.source, name, n.getStart()).slice(-1);
          if (!bodies.length) bodies = parsed.filter((f) => /\/use[A-Z]\w*\.tsx?$/.test(f.path)).flatMap((f) => declarations(f.source, name));
        }
        checked++;
        if (bodies.some((b) => careless(b) || unasked(b))) offenders.push(`${file.path}:${file.source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      });
    }
    expect(checked).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });

  it('every handler that acts on Escape asks it first, wherever it listens', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const file of parsed) {
      const handlers = new Set<ts.Node>();
      walk(file.source, (n) => {
        if (!ts.isBinaryExpression(n) || !/\bkey\s*[!=]==\s*['"]Escape['"]$/.test(n.getText())) return;
        let fn: ts.Node = n.parent;
        while (fn.parent && !ts.isFunctionLike(fn)) fn = fn.parent;
        handlers.add(fn);
      });
      for (const fn of handlers) {
        checked++;
        if (unasked(fn.getText())) offenders.push(`${file.path}:${file.source.getLineAndCharacterOfPosition(fn.getStart()).line + 1}`);
      }
    }
    expect(checked).toBeGreaterThan(40);
    expect(offenders).toEqual([]);
  });
});
