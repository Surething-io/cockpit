/**
 * Contract for how a JS/TS call is resolved. Exactness is proven, never
 * presumed: an edge is EXACT only when the call matches a shape on this
 * whitelist with every precondition holding —
 *
 *   W1  bare `m()` / `<M/>` to a module function or class: under the binding
 *       model, no enclosing scope binds `m` and none is dynamic. The model is
 *       what these tests enumerate — scopes (function parameters / body, block,
 *       switch, for heads, catch, a class name over its body and extends,
 *       static blocks, member positions), every grammar declaration ×
 *       wrapper (DECLARATION_BINDINGS), `var` hoisting, and dynamic scopes
 *       (`with`; direct `eval` / `(eval)` in a function's parameters, body or
 *       the outward-evaluated parts of its members). Outside the model, and
 *       so possibly inexact: Annex B block-function hoisting in sloppy JS,
 *       and eval forms or positions not listed here;
 *   W2  `this.m()` where the syntax tree binds `this` to a top-level class or
 *       object literal (method, function-valued property, field value, static
 *       block — never through a computed name, a member or parameter decorator
 *       or `extends`) that has a method `m` on the same side — static `this`
 *       (static method, static field, static block) reaches only static
 *       members, instance `this` only instance members;
 *   W3  `imp.m()` where `imp` is a runtime import binding (never `import type`
 *       or `{ type m }`: those bind no value, so nothing is called through
 *       them) that no enclosing scope shadows, and the chain is one level deep;
 *   W4  bare `m()` resolved through a runtime import, under W1's preconditions.
 *
 * Every rule also needs the binding it resolves through to be the declared
 * one: a name or member written anywhere in the file (`m = …`, `o.m = …`,
 * `this.m = …`, `m++`) may hold something else when the call runs, so a call
 * through it is a guess. Writes from other files are outside the model. An
 * import receiver that is a class reaches only its static members exactly.
 *
 * Anything else that matches by name is a guess, labelled `byName` (CR3:
 * `this.x.m()`, `make().m()`, `super.m()`, an unknown `this`, a dynamic
 * scope). There is no edge only where one is impossible: a bare call to a
 * method, a call shadowed by a local binding — and, by the index's convention
 * in every language, from a function to itself: the call graph has no
 * self-loops. A construct no one enumerated
 * therefore lands on byName at worst — the fallback test below holds that.
 *
 * The fixtures hold every form, and the tests assert complete edge sets, so an
 * extra edge, a missing one or a wrong label all fail.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { growth } from '../../../../../../../constraints/growth';
import { getCodeIndex, invalidateIndex } from './codeIndex';
import { getServerParser } from './serverTreeSitter';
import { DECLARATION_BINDINGS, constantString, extractRawCalls } from '../../../common/syntax/extractCalls';

let cwd: string;
async function write(file: string, content: string) {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), content);
}
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-call-resolution-'));
  execFileSync('git', ['init', '-q'], { cwd });
});
afterEach(async () => { invalidateIndex(cwd); await fs.rm(cwd, { recursive: true, force: true }); });

const FORMS = `import { spawn } from 'node:child_process';
import { helper } from './lib';
declare function make(): Pipe;
export class Host {
  sock = make();
  spawn() { return 1; }
  start() { spawn('ls'); this.spawn(); return this.send('x'); }
  send(msg: string) { this.sock.write(msg); return helper(); }
}
export class Pipe {
  write(s: string) { return s; }
  send(m: string) { return m; }
  run() { return this.send('y'); }
}
export function reader(lines: string[]) { write(lines[0]); }
export function chain() { return make().write('q'); }
export class Child extends Pipe {
  go() { return super.send('s'); }
}
export const api = {
  ping() { return 1; },
  pong() { return this.ping(); },
};
`;

/** `from -> to` for every call edge leaving forms.ts, `~` marking byName. */
async function edgesOfForms() {
  const file = (await getCodeIndex(cwd)).files.get('forms.ts')!;
  type Edge = { from: string; byName?: boolean };
  const mark = (e: Edge) => (e.byName ? ' ~' : '');
  return [
    ...file.intraCalls.map(e => `${e.from} -> ${e.to}${mark(e)}`),
    ...file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${mark(e)}`),
  ].sort();
}

describe('call resolution contract (CR1–CR4)', () => {
  it('resolves each call form by its own rule, and labels only the guesses', async () => {
    await write('lib.ts', 'export function helper() { return 1; }\n');
    await write('forms.ts', FORMS);
    expect(await edgesOfForms()).toEqual([
      // CR2: this.m() → the enclosing class only (Pipe>send / Host>send never cross).
      'Host>send -> lib.ts#helper',          // import: exact, unchanged
      'Host>send -> Pipe>write ~',           // CR3: this.sock.write — receiver type unknown
      'Host>start -> Host>send',
      'Host>start -> Host>spawn',            // this.spawn(); the bare spawn() is the import (CR1)
      'Pipe>run -> Pipe>send',
      'api>pong -> api>ping',                // CR2 holds for object literals too
      'Child>go -> Host>send ~',             // CR3: super.send — base class not indexed
      'Child>go -> Pipe>send ~',
      'chain -> Pipe>write ~',               // CR3: make().write
      // CR1: reader's bare write() matches no method — no edge at all.
    ].sort());
  });

  it('keeps an exact edge exact when the same target is also reached by name', async () => {
    await write('both.ts', [
      'export class Store {',
      '  read() { return 1; }',
      '  twice() { this.read(); return make().read(); }',
      '}',
      'declare function make(): Store;',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('both.ts')!;
    expect(file.intraCalls.map(e => [e.from, e.to, Boolean((e as { byName?: boolean }).byName)])).toEqual([
      ['Store>twice', 'Store>read', false],
    ]);
  });

  it('CR2: this.m() finds the owner wherever `this` appears', async () => {
    await write('owners.ts', [
      'export class C {',
      '  value = this.k();',
      '  static s = this.k();',
      '  constructor() { this.k(); }',
      '  k() { return 1; }',
      '  viaArrow() { return [1].map(() => this.k()); }',
      '  get g() { return this.k(); }',
      '}',
      // One member per line: calls are attributed by line (a registered limit, not this contract).
      'export const o = {',
      '  a() { return 1; },',
      '  b() { return this.a(); },',
      '};',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('owners.ts')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${(e as { byName?: boolean }).byName ? ' ~' : ''}`).sort()).toEqual([
      'C -> C>k',               // instance and static field initializers: the caller is the class
      'C>constructor -> C>k',
      'C>g -> C>k',
      'C>viaArrow -> C>k',      // arrow keeps the method's `this`
      'o>b -> o>a',
    ]);
  });

  it('CR1: a binding in any enclosing scope shadows the file-level function and the import', async () => {
    await write('lib.ts', 'export function imp() { return 1; }\n');
    await write('shadow.ts', [
      "import { imp } from './lib';",
      'function m() { return 0; }',
      'export function param(m: () => void) { m(); }',
      'export function destructured({ m }: { m: () => void }) { m(); }',
      'export function defaulted(m = () => 1) { m(); }',
      'export function local() { const m = () => 2; m(); }',
      'export function letLocal() { let m = () => 2; m(); }',
      'export function hoisted() { m(); var m = () => 3; }',
      'export function inner() { function m() { return 4; } m(); }',
      'export function innerClass() { class m {} m(); }',
      'export function caught() { try { imp(); } catch (m) { m(); } }',
      'export function loop(fs: Array<() => void>) { for (const m of fs) m(); }',
      'export const arrowParam = (m: () => void) => m();',
      'export function importShadow(imp: () => void) { imp(); }',
      'export class K {',
      '  run(m: () => void) { m(); }',
      '}',
      'export function blockSibling() { { const m = 1; } m(); }',
      'export function plain() { m(); imp(); }',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('shadow.ts')!;
    const edges = [
      ...file.intraCalls.map(e => `${e.from} -> ${e.to}`),
      ...file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}`),
    ].sort();
    expect(edges).toEqual([
      'blockSibling -> m',      // a binding in a sibling block does not reach the call
      'caught -> lib.ts#imp',   // the try block is outside the catch binding
      'plain -> lib.ts#imp',
      'plain -> m',
    ]);
  });

  /**
   * CR1 against the ECMAScript scope rules, one row per (scope × binding form ×
   * call position). Each row is its own top-level function (or class) calling a
   * bare `m()`; a module-level `function m` exists, so an unshadowed call has an
   * edge to it and a shadowed one has none. Fixture and expectation are both
   * generated from this table.
   */
  const SCOPE_TABLE: Array<{ row: string; from: string; shadowed: boolean; code: string }> = [
    // Function: parameter scope (all parameter forms), own name of a named function expression.
    { row: 'plain parameter', from: 'p1', shadowed: true, code: 'export function p1(m: () => void) {\n  m();\n}' },
    { row: 'object pattern', from: 'p2', shadowed: true, code: 'export function p2({ m }: { m: () => void }) {\n  m();\n}' },
    { row: 'renamed pattern', from: 'p3', shadowed: true, code: 'export function p3({ a: m }: { a: () => void }) {\n  m();\n}' },
    { row: 'array pattern', from: 'p4', shadowed: true, code: 'export function p4([m]: Array<() => void>) {\n  m();\n}' },
    { row: 'defaulted parameter', from: 'p5', shadowed: true, code: 'export function p5(m = () => 1) {\n  m();\n}' },
    { row: 'rest parameter', from: 'p6', shadowed: true, code: 'export function p6(...m: any) {\n  m();\n}' },
    { row: 'arrow parameter', from: 'p7', shadowed: true, code: 'export const p7 = (m: () => void) =>\n  m();' },
    { row: 'bare arrow parameter', from: 'p8', shadowed: true, code: 'export const p8 = m =>\n  m();' },
    { row: 'named function expression', from: 'p9', shadowed: true, code: 'export const p9 = function m(): unknown {\n  return m();\n};' },
    { row: 'earlier parameter, in a default', from: 'p10', shadowed: true, code: 'export function p10(m: () => number, x = m()) {\n  return x;\n}' },
    { row: 'default param vs body var', from: 'p11', shadowed: false, code: 'export function p11(x = m()) {\n  var m = () => 2;\n  return x;\n}' },
    { row: 'method parameter', from: 'P12>run', shadowed: true, code: 'export class P12 {\n  run(m: () => void) {\n    m();\n  }\n}' },
    // Function body: var (hoisted, also from nested blocks and for heads), let, const, function, class.
    { row: 'body const', from: 'b1', shadowed: true, code: 'export function b1() {\n  const m = () => 1;\n  m();\n}' },
    { row: 'body let', from: 'b2', shadowed: true, code: 'export function b2() {\n  let m = () => 1;\n  m();\n}' },
    { row: 'body var after the call', from: 'b3', shadowed: true, code: 'export function b3() {\n  m();\n  var m = () => 1;\n}' },
    { row: 'var in a nested block', from: 'b4', shadowed: true, code: 'export function b4(a: boolean) {\n  if (a) { var m = () => 1; }\n  m();\n}' },
    { row: 'var in a for-of head', from: 'b5', shadowed: true, code: 'export function b5(xs: Array<() => void>) {\n  for (var m of xs) {}\n  m();\n}' },
    { row: 'inner function', from: 'b6', shadowed: true, code: 'export function b6() {\n  function m() { return 1; }\n  m();\n}' },
    { row: 'inner class', from: 'b7', shadowed: true, code: 'export function b7() {\n  class m {}\n  (m as any);\n  m();\n}' },
    { row: 'outer function binding', from: 'b8', shadowed: true, code: 'export function b8(m: () => void) {\n  return () => m();\n}' },
    // Blocks: a block binds only inside itself.
    { row: 'enclosing block', from: 'k1', shadowed: true, code: 'export function k1() {\n  {\n    const m = () => 1;\n    m();\n  }\n}' },
    { row: 'sibling block', from: 'k2', shadowed: false, code: 'export function k2() {\n  { const m = 1; }\n  m();\n}' },
    { row: 'let in an if block, call after', from: 'k3', shadowed: false, code: 'export function k3(a: boolean) {\n  if (a) { let m = 1; }\n  m();\n}' },
    // switch: all cases share one block scope; it ends with the switch.
    { row: 'switch: declared in another case', from: 's1', shadowed: true, code: 'export function s1(x: number) {\n  switch (x) {\n    case 1: const m = () => 1; break;\n    case 2: m(); break;\n  }\n}' },
    { row: 'switch: function in the same case', from: 's2', shadowed: true, code: 'export function s2(x: number) {\n  switch (x) {\n    default: function m() { return 1; } m();\n  }\n}' },
    { row: 'switch: call after the switch', from: 's3', shadowed: false, code: 'export function s3(x: number) {\n  switch (x) {\n    case 1: const m = 1;\n  }\n  m();\n}' },
    // Loops: let / const in a head bind the loop only.
    { row: 'for let head', from: 'l1', shadowed: true, code: 'export function l1(fs: Array<() => void>) {\n  for (let m = fs[0]; ; ) { m(); break; }\n}' },
    { row: 'for-of const head', from: 'l2', shadowed: true, code: 'export function l2(fs: Array<() => void>) {\n  for (const m of fs) { m(); }\n}' },
    { row: 'for-of let head, call after', from: 'l3', shadowed: false, code: 'export function l3(fs: Array<() => void>) {\n  for (let m of fs) {}\n  m();\n}' },
    // catch: the parameter binds the catch block only.
    { row: 'catch parameter', from: 'c1', shadowed: true, code: 'export function c1() {\n  try { return 1; }\n  catch (m: any) { m(); }\n}' },
    { row: 'try block beside catch', from: 'c2', shadowed: false, code: 'export function c2() {\n  try { m(); }\n  catch (m: any) { return m; }\n}' },
    // Classes: a class expression's name binds inside it; a static block has its own var scope.
    { row: 'class expression name', from: 'x1', shadowed: true, code: 'export function x1() {\n  return class m {\n    f() { return m(); }\n  };\n}' },
    { row: 'static block var', from: 'X2', shadowed: true, code: 'export class X2 {\n  static {\n    var m = () => 1;\n    m();\n  }\n}' },
    { row: 'static block var in a nested block', from: 'X3', shadowed: true, code: 'export class X3 {\n  static {\n    if (Math.random()) { var m = () => 1; }\n    m();\n  }\n}' },
    // TypeScript declarations: every one with a runtime binding shadows; type-only ones do not.
    { row: 'enum', from: 't1', shadowed: true, code: 'export function t1() {\n  enum m { A }\n  m();\n}' },
    { row: 'abstract class', from: 't2', shadowed: true, code: 'export function t2() {\n  abstract class m {}\n  m();\n}' },
    { row: 'namespace', from: 't3', shadowed: true, code: 'export function t3() {\n  namespace m { export const x = 1; }\n  m();\n}' },
    { row: 'module block', from: 't4', shadowed: true, code: 'export function t4() {\n  module m { }\n  m();\n}' },
    { row: 'import alias', from: 't5', shadowed: true, code: 'export function t5() {\n  namespace O { export const x = () => 1; }\n  import m = O.x;\n  m();\n}' },
    { row: 'declare const', from: 't6', shadowed: true, code: 'export function t6() {\n  declare const m: () => void;\n  m();\n}' },
    { row: 'declare function', from: 't7', shadowed: true, code: 'export function t7() {\n  declare function m(): void;\n  m();\n}' },
    { row: 'overload signature', from: 't8', shadowed: true, code: 'export function t8() {\n  function m(): void;\n  m();\n}' },
    { row: 'abstract class name inside it', from: 't9', shadowed: true, code: 'export function t9() {\n  return abstract class m {\n    f() { return m(); }\n  };\n}' },
    { row: 'interface (type only)', from: 't10', shadowed: false, code: 'export function t10() {\n  interface m { a: 1 }\n  m();\n}' },
    { row: 'type alias (type only)', from: 't11', shadowed: false, code: 'export function t11() {\n  type m = number;\n  m();\n}' },
    // Control: nothing binds m.
    { row: 'no binding', from: 'n1', shadowed: false, code: 'export function n1() {\n  m();\n}' },
  ];

  it('CR1: a bare call is shadowed exactly where the ECMAScript scope rules say', async () => {
    await write('scopes.ts', ['function m() { return 0; }', ...SCOPE_TABLE.map(r => `// ${r.row}\n${r.code}`)].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('scopes.ts')!;
    const toM = new Set(file.intraCalls.filter(e => e.to === 'm').map(e => e.from));
    const wrong = SCOPE_TABLE.filter(r => toM.has(r.from) === r.shadowed)
      .map(r => `${r.row} (${r.from}): ${r.shadowed ? 'shadowed, but has an edge to m' : 'not shadowed, but has no edge to m'}`);
    expect(wrong).toEqual([]);
  });

  it('a call of a call is not a bare call: this.m()() and make().m()() only call m as a method', async () => {
    await write('chain.ts', [
      'function m() { return 0; }',
      'declare function make(): Q;',
      'export class Q {',
      '  m() { return () => 1; }',
      '  go() { return this.m()(); }',
      '  far() { return make().m()(); }',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('chain.ts')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${(e as { byName?: boolean }).byName ? ' ~' : ''}`).sort()).toEqual([
      'Q>far -> Q>m ~',
      'Q>go -> Q>m',
    ]);
  });

  it('CR2: the owner of `this` comes from the syntax tree, never from an outer class', async () => {
    await write('thisowner.ts', [
      'export class C {',
      '  value = this.k();',
      '  static s = this.k();',
      '  constructor() {',
      '    this.k();',
      '  }',
      '  k() { return 1; }',
      '  get g() {',
      '    return this.k();',
      '  }',
      '  arrow() {',
      '    return [1].map(() => this.k());',
      '  }',
      '  fnExpr() {',
      '    return function (this: { k(): number }) { return this.k(); };',
      '  }',
      '  nestedObj() {',
      '    const inner = { k() { return 2; }, f() { return this.k(); } };',
      '    return inner;',
      '  }',
      '  nestedClass() {',
      '    return class { k() { return 3; } f() { return this.k(); } };',
      '  }',
      '  static {',
      '    this.k();',
      '  }',
      '}',
      'export const o = {',
      '  a() { return 1; },',
      '  b() { return this.a(); },',
      '  c: function () { return this.a(); },',
      '};',
      'export function top(this: { k(): number }) {',
      '  return this.k();',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('thisowner.ts')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${(e as { byName?: boolean }).byName ? ' ~' : ''}`).sort()).toEqual([
      'C -> C>k',               // W2: field initializers and the static block bind the class
      'C>arrow -> C>k',         // an arrow passes the method's `this` through
      'C>constructor -> C>k',
      'C>fnExpr -> C>k ~',      // a plain function's own `this`: unknown → a guess, never exact
      'C>g -> C>k',
      'C>nestedClass -> C>k ~', // owners the index has no symbol for → a guess, never the outer class as fact
      'C>nestedObj -> C>k ~',
      'o>b -> o>a',
      'o>c -> o>a',             // W2: a function-valued property is a method of its object
      'top -> C>k ~',
    ]);
  });

  it('extracting calls is linear in their number (scope bindings are not rescanned per call)', async () => {
    const parser = await getServerParser('typescript');
    const trees: { delete(): void }[] = [];
    const parse = (n: number) => {
      const body = Array.from({ length: n }, (_, i) => `  const v${i} = 1;\n  m();`).join('\n');
      const tree = parser.parse(`function m() { return 0; }\nexport function big() {\n${body}\n}\n`)!;
      trees.push(tree);
      return { n, tree };
    };
    try {
      expect(growth(60, 8, parse, ({ n, tree }) => {
        expect(extractRawCalls(tree.rootNode).filter(c => c.calleeName === 'm')).toHaveLength(n);
      })).toBeLessThan(24);
    } finally {
      for (const tree of trees) tree.delete();
    }
  }, 60_000);

  /**
   * Where inside a class or object member a call sits decides its scope and its
   * `this`: only a member's parameters, body, field value and static block are
   * inside it; a computed name, a decorator and `extends` are evaluated outside,
   * with the outer bindings and the outer `this`. Checked on the extracted call
   * itself, so line-based caller attribution plays no part.
   */
  const MEMBER_TABLE: Array<{ row: string; code: string; call: string; shadowed?: boolean; thisOwner?: string }> = [
    // CR1 — `m` is a module function; does the member's parameter shadow the call?
    { row: 'method body, parameter m', code: 'class P {\n  run(m: any) { m(); }\n}', call: 'm', shadowed: true },
    { row: 'computed method name, parameter m', code: 'class P {\n  [m()](m: any) { return m; }\n}', call: 'm', shadowed: false },
    { row: 'object computed key, parameter m', code: 'const o = {\n  [m()](m: any) { return m; },\n};', call: 'm', shadowed: false },
    { row: 'computed field name', code: 'class P {\n  [m()] = 1;\n}', call: 'm', shadowed: false },
    { row: 'field value', code: 'class P {\n  v = m();\n}', call: 'm', shadowed: false },
    { row: 'decorator, parameter m', code: 'class P {\n  @d(m()) run(m: any) { return m; }\n}', call: 'm', shadowed: false },
    { row: 'extends', code: 'class P extends m() {}', call: 'm', shadowed: false },
    { row: 'parameter decorator, parameter m', code: 'class P {\n  run(@d(m()) m: any) { return m; }\n}', call: 'm', shadowed: false },
    // CR2 — which indexed object (if any) `this` is bound to.
    { row: 'method body', code: 'class C {\n  k() { return 1; }\n  run() { this.k(); }\n}', call: 'k', thisOwner: 'C' },
    { row: 'default parameter', code: 'class C {\n  k() { return 1; }\n  run(x = this.k()) { return x; }\n}', call: 'k', thisOwner: 'C' },
    { row: 'field value', code: 'class C {\n  k() { return 1; }\n  v = this.k();\n}', call: 'k', thisOwner: 'C' },
    { row: 'static block', code: 'class C {\n  static k() { return 1; }\n  static { this.k(); }\n}', call: 'k', thisOwner: 'C' },
    { row: 'computed method name (module this)', code: 'class C {\n  k() { return 1; }\n  [this.k()]() {}\n}', call: 'k', thisOwner: undefined },
    { row: 'computed field name (module this)', code: 'class C {\n  k() { return 1; }\n  [this.k()] = 1;\n}', call: 'k', thisOwner: undefined },
    { row: 'decorator (module this)', code: 'class C {\n  k() { return 1; }\n  @d(this.k()) run() {}\n}', call: 'k', thisOwner: undefined },
    { row: 'extends (module this)', code: 'class C extends this.k() {}', call: 'k', thisOwner: undefined },
    { row: 'parameter decorator (module this)', code: 'class C {\n  k() { return 1; }\n  run(@d(this.k()) x: any) { return x; }\n}', call: 'k', thisOwner: undefined },
    { row: 'computed key of an object nested in a method', code: 'class C {\n  k() { return 1; }\n  run() { return { [this.k()]() {} }; }\n}', call: 'k', thisOwner: 'C' },
    { row: 'object method', code: 'const o = {\n  k() { return 1; },\n  run() { return this.k(); },\n};', call: 'k', thisOwner: 'o' },
    { row: 'object computed key (module this)', code: 'const o = {\n  k() { return 1; },\n  [this.k()]() {},\n};', call: 'k', thisOwner: undefined },
  ];

  it('member positions: names, decorators and extends are outside the member', async () => {
    const parser = await getServerParser('typescript');
    const wrong: string[] = [];
    for (const r of MEMBER_TABLE) {
      const tree = parser.parse(`function m() { return 0; }\ndeclare function d(x: unknown): any;\n${r.code}\n`)!;
      try {
        const call = extractRawCalls(tree.rootNode).find(c => c.calleeName === r.call);
        if (!call) { wrong.push(`${r.row}: no call to ${r.call}`); continue; }
        if (r.shadowed !== undefined && Boolean(call.shadowed) !== r.shadowed) wrong.push(`${r.row}: shadowed=${Boolean(call.shadowed)}`);
        if ('thisOwner' in r && call.thisOwner !== r.thisOwner) wrong.push(`${r.row}: thisOwner=${call.thisOwner}`);
      } finally {
        tree.delete();
      }
    }
    expect(wrong).toEqual([]);
  });

  it('W3: an import receiver is exact only unshadowed and one level deep', async () => {
    await write('lib.ts', 'export function write() { return 1; }\nexport const other = { write() { return 2; } };\n');
    await write('recv.ts', [
      "import * as lib from './lib';",
      'export function direct() {',
      '  return lib.write();',
      '}',
      'export function chain() {',
      '  return lib.other.write();',
      '}',
      'export function shadowed(lib: { write(): number }) {',
      '  return lib.write();',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('recv.ts')!;
    expect(file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${e.byName ? ' ~' : ''}`).sort())
      .toEqual(['direct -> lib.ts#write']);
  });

  /**
   * The fallback property: constructs no rule names — dynamic scopes, aliases,
   * deep or shadowed receivers, computed callees, super — may come out as
   * guesses or not at all, never exact.
   */
  it('fallback: no construct outside the whitelist yields an exact edge', async () => {
    await write('lib.js', 'export function write() { return 1; }\nexport const other = { write() { return 2; } };\nexport function tool() { return 3; }\n');
    await write('corpus.js', [
      "import * as lib from './lib';",
      "import { tool } from './lib';",
      'function write() { return 0; }',
      'export class K {',
      '  m() { return 1; }',
      '  alias() {',
      '    const f = this.m;',
      '    return f();',
      '  }',
      '}',
      'export class Sub extends K {',
      '  up() {',
      '    return super.m();',
      '  }',
      '}',
      'export function withScope(o) {',
      '  with (o) { write(); }',
      '}',
      'export function evalScope() {',
      "  eval('var write = () => 2');",
      '  return write();',
      '}',
      'export function evalOuter() {',
      "  eval('var tool = () => 2');",
      '  return () => tool();',
      '}',
      'export function chain() {',
      '  return lib.other.write();',
      '}',
      'export function shadowRecv(lib) {',
      '  return lib.write();',
      '}',
      'export function shadowCallee(tool) {',
      '  return tool();',
      '}',
      'export function comma() {',
      '  return (0, lib.write)();',
      '}',
      'export function subscript() {',
      "  return lib['write']();",
      '}',
      'export function control() {',
      '  write();',
      '  return lib.write();',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('corpus.js')!;
    const edges = [
      ...file.intraCalls.map(e => ({ from: e.from, to: e.to, byName: Boolean(e.byName) })),
      ...file.outgoingCalls.map(e => ({ from: e.from, to: `${e.to.filePath}#${e.to.qualifiedName}`, byName: Boolean(e.byName) })),
    ];
    const exact = edges.filter(e => !e.byName && e.from !== 'control').map(e => `${e.from} -> ${e.to}`);
    expect(exact).toEqual([]);
    // Control: the same callees, written plainly, are exact.
    expect(edges.filter(e => e.from === 'control').map(e => `${e.to}${e.byName ? ' ~' : ''}`).sort()).toEqual(['lib.js#write', 'write']);
    // Dynamic scopes keep the lead as a guess rather than dropping it.
    expect(edges.filter(e => e.from === 'withScope' || e.from === 'evalScope').map(e => `${e.from} -> ${e.to} ${e.byName ? '~' : ''}`).sort())
      .toEqual(['evalScope -> write ~', 'withScope -> write ~']);
  });

  it('identifier receivers: import → exact; local, module-level → guesses; a global → nothing', async () => {
    await write('lib.ts', 'export function read() { return 1; }\n');
    await write('ids.ts', [
      "import * as lib from './lib';",
      'export class Store {',
      '  read() { return 2; }',
      '}',
      'const store = new Store();',
      'export function viaImport() {',
      '  return lib.read();',
      '}',
      'export function viaLocal(s: Store) {',
      '  return s.read();',
      '}',
      'export function viaModule() {',
      '  return store.read();',
      '}',
      'export function viaGlobal() {',
      '  return JSON.read();',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('ids.ts')!;
    expect([
      ...file.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`),
      ...file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${e.byName ? ' ~' : ''}`),
    ].sort()).toEqual([
      'viaImport -> lib.ts#read',
      'viaLocal -> Store>read ~',
      'viaModule -> Store>read ~',
    ]);
  });

  it('every declaration node of the JS/TS grammars is classified (runtime binding or type only)', async () => {
    const DECLARATION = /_declaration$|^internal_module$|^module$|^import_alias$|^function_signature$/;
    const missing: string[] = [];
    for (const grammar of ['typescript', 'tsx', 'javascript'] as const) {
      const lang = (await getServerParser(grammar)).language!;
      for (let id = 0; id < lang.nodeTypeCount; id++) {
        const type = lang.nodeTypeForId(id);
        if (type && lang.nodeTypeIsNamed(id) && DECLARATION.test(type) && !(type in DECLARATION_BINDINGS)) missing.push(`${grammar}: ${type}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it('fallback, part 2: member JSX, eval in parameters, this.m() in a dynamic scope, a deep global chain', async () => {
    await write('ui.tsx', [
      'export function Foo() { return null; }',
      'export function member() {',
      '  return <Foo.Bar />;',
      '}',
      'export function plain() {',
      '  return <Foo />;',
      '}',
    ].join('\n'));
    await write('dyn.js', [
      'function m() { return 0; }',
      'export function paramEval(x = eval("1"), y = m()) {',
      '  return y;',
      '}',
      'export class D {',
      '  k() { return 1; }',
      '  run() {',
      '    eval("var k = 1");',
      '    return this.k();',
      '  }',
      '}',
      'export class Store {',
      '  read() { return 2; }',
      '}',
      'export function deepGlobal() {',
      '  return JSON.foo.read();',
      '}',
    ].join('\n'));
    const index = await getCodeIndex(cwd);
    const label = (f: string) => index.files.get(f)!.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`).sort();
    expect(label('ui.tsx')).toEqual(['plain -> Foo']);                 // <Foo.Bar/> is not <Foo/>
    expect(label('dyn.js')).toEqual(['D>run -> D>k ~', 'paramEval -> m ~']); // dynamic scopes: guesses; JSON is a global
  });

  /** First extracted call to `name` in `code` (TypeScript), with a module-level `function m`. */
  async function callIn(code: string, name = 'm', grammar: 'typescript' | 'javascript' = 'typescript') {
    const tree = (await getServerParser(grammar)).parse(`function m() { return 0; }\n${code}\n`)!;
    try {
      return extractRawCalls(tree.rootNode).find(c => c.calleeName === name);
    } finally {
      tree.delete();
    }
  }

  it('W1: every runtime declaration shadows m in every wrapping context it can take', async () => {
    // Declaration forms binding `m` at runtime, and the wrappers each can sit in.
    const DECLS: Array<{ decl: string; declare?: string }> = [
      { decl: 'const m = () => 1;', declare: 'declare const m: () => void;' },
      { decl: 'let m = () => 1;', declare: 'declare let m: () => void;' },
      { decl: 'var m = () => 1;', declare: 'declare var m: () => void;' },
      { decl: 'function m() { return 2; }', declare: 'declare function m(): void;' },
      { decl: 'function* m() { yield 1; }' },
      { decl: 'function m(): void;' },
      { decl: 'class m {}', declare: 'declare class m {}' },
      { decl: 'abstract class m {}', declare: 'declare abstract class m {}' },
      { decl: 'enum m { A }', declare: 'declare enum m { A }' },
      { decl: 'namespace m { }', declare: 'declare namespace m { }' },
      { decl: 'module m { }', declare: 'declare module m { }' },
      { decl: 'import m = O.x;' },
    ];
    const wrong: string[] = [];
    for (const { decl, declare } of DECLS) {
      const forms = [decl, `export ${decl}`, ...(declare ? [declare, `export ${declare}`] : [])];
      for (const form of forms) {
        const code = `namespace O { export const x = () => 1; }\nnamespace N {\n  ${form}\n  export function run() { return m(); }\n}`;
        const call = await callIn(code);
        if (!call?.shadowed) wrong.push(`namespace body: ${form}`);
      }
      const inFunction = await callIn(`export function f() {\n  namespace O { export const x = () => 1; }\n  ${decl}\n  return m();\n}`);
      if (!inFunction?.shadowed) wrong.push(`function body: ${decl}`);
    }
    const using = await callIn('export function g(x) {\n  using m = x;\n  return m();\n}', 'm', 'javascript');
    if (!using?.shadowed) wrong.push('function body: using m = x;');
    expect(wrong).toEqual([]);
  });

  it('W1: a class name binds in its own extends clause and body, not outside a class expression', async () => {
    const rows: Array<[string, string, boolean]> = [
      ['class expression: extends', 'export const C = class m extends m() {};', true],
      ['class expression: body', 'export const C = class m {\n  f() { return m(); }\n};', true],
      ['class expression: after it', 'export const C = class m {};\nexport const D = m();', false],
      ['class declaration elsewhere: extends', 'export class K extends m() {}', false],
      ['class declaration in a function: extends', 'export function f() {\n  class m extends m() {}\n}', true],
      // A decorator is evaluated outside the class: computing its bindings first must not hide the class name from extends.
      ['decorated class expression: extends', 'declare function dec(): any;\nexport const C = @dec() class m extends m() {};', true],
      ['decorator call itself (outside the class)', 'declare function dec(x: unknown): any;\nexport const C = @dec(m()) class n {};', false],
    ];
    const wrong: string[] = [];
    for (const [row, code, shadowed] of rows) {
      const call = await callIn(code);
      if (Boolean(call?.shadowed) !== shadowed) wrong.push(`${row}: shadowed=${Boolean(call?.shadowed)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('W1: direct eval is recognised in every form; indirect eval is not dynamic', async () => {
    const rows: Array<[string, boolean]> = [
      ['eval("1")', true],
      ['(eval)("1")', true],
      ['((eval))("1")', true],
      ['(0, eval)("1")', false],
      ['window.eval("1")', false],
      ['globalThis.eval("1")', false],
    ];
    // Where a direct eval sits: the parts of a nested member evaluated in the
    // outer function (a computed name) count; a nested body or parameter list does not.
    const placed: Array<[string, boolean]> = [
      ['const o = { [eval("var m = () => 1")]() {} }', true],
      ['class K { [eval("var m = () => 1")]() {} }', true],
      ['const o = { k() { eval("1"); } }', false],
      ['const o = { k(x = eval("1")) { return x; } }', false],
      ['const f2 = () => eval("1")', false],
    ];
    const wrong: string[] = [];
    for (const [evalForm, dynamic] of [...rows, ...placed]) {
      const call = await callIn(`export function f() {\n  ${evalForm};\n  return m();\n}`, 'm', 'javascript');
      if (Boolean(call?.dynamicScope) !== dynamic) wrong.push(`${evalForm}: dynamicScope=${Boolean(call?.dynamicScope)}`);
    }
    expect(wrong).toEqual([]);
  });

  /**
   * W3 / W4 rest on "is an import binding". Only a runtime import binds a
   * value: a type-only import is erased, so a call through it has no target
   * (no edge) — whether imported directly, through a barrel, or forwarded.
   */
  it('W3 / W4: only runtime imports bind; every type-only import form binds nothing', async () => {
    await write('lib.ts', 'export function m() { return 1; }\nexport default function d() { return 2; }\n');
    const ROWS: Array<[string, string[], string[]]> = [
      // [import lines, calls, expected edges from `use`]
      ["import { m } from './lib';", ['m()'], ['use -> lib.ts#m']],
      ["import * as imp from './lib';", ['imp.m()'], ['use -> lib.ts#m']],
      ["import d from './lib';", ['d()'], ['use -> lib.ts#d']],
      ["import type from './lib';", ['type()'], ['use -> lib.ts#d']],   // a default import named `type`
      ["import type, { m } from './lib';", ['type()', 'm()'], ['use -> lib.ts#d', 'use -> lib.ts#m']],
      ["import type { m } from './lib';", ['m()'], []],
      ["import { type m } from './lib';", ['m()'], []],
      ["import { type m as n } from './lib';", ['n()'], []],
      ["import type * as imp from './lib';", ['imp.m()'], []],
      ["import type d from './lib';", ['d()'], []],
      ["import { type m, default as d } from './lib';", ['m()', 'd()'], ['use -> lib.ts#d']],
      // through a barrel: a type-only re-export or forward publishes no value
      ["import { m } from './typeBarrel';", ['m()'], []],
      ["import { m } from './specBarrel';", ['m()'], []],
      ["import { m } from './forwardBarrel';", ['m()'], []],
    ];
    await write('typeBarrel.ts', "export type { m } from './lib';\n");
    await write('specBarrel.ts', "export { type m } from './lib';\n");
    await write('forwardBarrel.ts', "import type { m } from './lib';\nexport { m };\n");
    for (const [i, [imports, calls]] of ROWS.entries()) {
      await write(`use${i}.ts`, `${imports}\nexport function use() {\n  ${calls.map(c => `${c};`).join(' ')}\n}\n`);
    }
    const index = await getCodeIndex(cwd);
    const actual = ROWS.map(([imports], i) => [imports, index.files.get(`use${i}.ts`)!.outgoingCalls
      .map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${e.byName ? ' ~' : ''}`).sort()]);
    expect(actual).toEqual(ROWS.map(([imports, , edges]) => [imports, edges]));
  });

  it('no self-loops: recursion has no edge, and never falls back to a guess at another method', async () => {
    await write('self.ts', [
      'export function f(n: number): number {',
      '  return n > 0 ? f(n - 1) : 0;',
      '}',
      'export class A {',
      '  m(): number { return this.m(); }',
      '}',
      'export class B {',
      '  m() { return 1; }',
      '}',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('self.ts')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`)).toEqual([]);
  });
  it('dynamic scope follows member position: a body eval does not reach names, decorators or defaults', async () => {
    // [code, grammar, dynamic] — the call to m sits where the row says; the eval where it says.
    const rows: Array<[string, 'typescript' | 'javascript', boolean]> = [
      ['class K { [m()]() { eval("1"); } }', 'javascript', false],
      ['const o = { [m()]() { eval("1"); } }', 'javascript', false],
      ['declare function d(x: unknown): any;\nclass K { run(@d(m()) x: any) { eval("1"); } }', 'typescript', false],
      ['class K { run(x = m()) { eval("1"); } }', 'javascript', false],
      ['class K { run() { eval("1"); return m(); } }', 'javascript', true],
      ['class K { run(x = eval("1"), y = m()) { return y; } }', 'javascript', true],
      ['class K { run(x = eval("1")) { return m(); } }', 'javascript', true],
    ];
    const wrong: string[] = [];
    for (const [code, grammar, dynamic] of rows) {
      const call = await callIn(code, 'm', grammar);
      if (!call) { wrong.push(`${code}: no call`); continue; }
      if (Boolean(call.dynamicScope) !== dynamic) wrong.push(`${code}: dynamicScope=${Boolean(call.dynamicScope)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('W1: implicit bindings — a non-arrow function binds `arguments`, an enum body binds its members', async () => {
    const rows: Array<[string, string, 'typescript' | 'javascript', boolean]> = [
      ['function arguments() { return 1; }\nexport function f() { return arguments(); }', 'arguments', 'javascript', true],
      ['function arguments() { return 1; }\nexport function f() { return (() => arguments())(); }', 'arguments', 'javascript', true],
      ['function arguments() { return 1; }\nexport const g = () => arguments();', 'arguments', 'javascript', false],
      ['function arguments() { return 1; }\nexport class K { run() { return arguments(); } }', 'arguments', 'javascript', true],
      ['export enum E { m = 1, n = m() }', 'm', 'typescript', true],
      ['export enum E { a = m() }', 'm', 'typescript', false],
    ];
    const wrong: string[] = [];
    for (const [code, name, grammar, shadowed] of rows) {
      const call = await callIn(code, name, grammar);
      if (!call) { wrong.push(`${code}: no call`); continue; }
      if (Boolean(call.shadowed) !== shadowed) wrong.push(`${code}: shadowed=${Boolean(call.shadowed)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a name or member written in the file is not provably the declared one: calls through it are guesses', async () => {
    await write('lib.js', 'export const api = { f() { return 1; }, g() { return 2; } };\n');
    await write('reassign.js', [
      "import { api } from './lib';",
      'function m() { return 1; }',
      'function n() { return 2; }',
      'function p() { return 3; }',
      'export function swap() { m = () => 0; p++; }',
      'export function callM() { return m(); }',
      'export function callN() { return n(); }',
      'export function callP() { return p(); }',
      'export const o = {',
      '  a() { return 1; },',
      '  b() { return this.a(); },',
      '  c() { return 2; },',
      '  d() { return this.c(); },',
      '};',
      'o.a = () => 0;',
      'export class C {',
      '  constructor() { this.k = () => 0; }',
      '  k() { return 1; }',
      '  j() { return 2; }',
      '  run() { return this.k(); }',
      '  run2() { return this.j(); }',
      '}',
      'api.f = () => 0;',
      'export function useF() { return api.f(); }',
      'export function useG() { return api.g(); }',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('reassign.js')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`).sort()).toEqual([
      'C>run -> C>k ~',
      'C>run2 -> C>j',
      'callM -> m ~',
      'callN -> n',
      'callP -> p ~',
      'o>b -> o>a ~',
      'o>d -> o>c',
    ]);
    expect(file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${e.byName ? ' ~' : ''}`).sort()).toEqual([
      'useF -> lib.js#api>f ~',
      'useG -> lib.js#api>g',
    ]);
  });

  it('W2 / W3: static and instance members are different sides; only the same side is exact', async () => {
    await write('lib.ts', 'export class K {\n  static s() { return 1; }\n  i() { return 2; }\n}\n');
    await write('sides.ts', [
      "import { K } from './lib';",
      'export class S {',
      '  static make() { return this.build(); }',
      '  static build() { return 1; }',
      '  inst() { return this.helper(); }',
      '  helper() { return 2; }',
      '  bad() { return this.build(); }',
      '  static bad2() { return this.helper(); }',
      '  static v = this.build();',
      '  w = this.helper();',
      '  static { this.build(); }',
      '}',
      'export function a() { return K.s(); }',
      'export function b() { return K.i(); }',
    ].join('\n'));
    const file = (await getCodeIndex(cwd)).files.get('sides.ts')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`).sort()).toEqual([
      'S -> S>build',
      'S -> S>helper',
      'S>bad -> S>build ~',
      'S>bad2 -> S>helper ~',
      'S>inst -> S>helper',
      'S>make -> S>build',
    ]);
    expect(file.outgoingCalls.map(e => `${e.from} -> ${e.to.filePath}#${e.to.qualifiedName}${e.byName ? ' ~' : ''}`).sort()).toEqual([
      'a -> lib.ts#K>s',
      'b -> lib.ts#K>i ~',
    ]);
  });
  it('a write is recognised through every assignment-target form', async () => {
    // [code, call, grammar, written] — `function m` is declared above each row.
    const rows: Array<[string, string, 'typescript' | 'javascript', boolean]> = [
      ['m = () => 0;\nexport const f = () => m();', 'm', 'javascript', true],
      ['[m] = [() => 0];\nexport const f = () => m();', 'm', 'javascript', true],
      ['[m = 1] = [];\nexport const f = () => m();', 'm', 'javascript', true],
      ['[a, ...m] = [];\nexport const f = () => m();', 'm', 'javascript', true],
      ['({ m } = o);\nexport const f = () => m();', 'm', 'javascript', true],
      ['({ a: m } = o);\nexport const f = () => m();', 'm', 'javascript', true],
      ['({ a: { m } } = o);\nexport const f = () => m();', 'm', 'javascript', true],
      ['({ m = 1 } = o);\nexport const f = () => m();', 'm', 'javascript', true],
      ['({ ...m } = o);\nexport const f = () => m();', 'm', 'javascript', true],
      ['(m) = () => 0;\nexport const f = () => m();', 'm', 'javascript', true],
      ['(m as any) = 0;\nexport const f = () => m();', 'm', 'typescript', true],
      ['m! = 0 as any;\nexport const f = () => m();', 'm', 'typescript', true],
      ['m ??= () => 0;\nexport const f = () => m();', 'm', 'javascript', true],
      ['m++;\nexport const f = () => m();', 'm', 'javascript', true],
      ['for (m of [() => 0]) {}\nexport const f = () => m();', 'm', 'javascript', true],
      ['for (m in {}) {}\nexport const f = () => m();', 'm', 'javascript', true],
      ['for (const m of []) {}\nexport const f = () => m();', 'm', 'javascript', false],
      ['const [n] = [m];\nexport const f = () => m();', 'm', 'javascript', false],
      // one-level members: x.m, x["m"], x[`m`], inside patterns, and a computed key (any member)
      ['const o = { m() {} };\no.m = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no["m"] = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no[`m`] = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\n[o.m] = [1];\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no[key] = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no.n = 1;\nexport const f = () => o.m();', 'm', 'javascript', false],
      ['export class C {\n  k() {}\n  run() { this["k"] = 1; return this.k(); }\n}', 'k', 'javascript', true],
      ['export class C {\n  k() {}\n  run() { [this.k] = [1]; return this.k(); }\n}', 'k', 'javascript', true],
      ['export class C {\n  k() {}\n  run(key) { this[key] = 1; return this.k(); }\n}', 'k', 'javascript', true],
      // wrappers with no runtime effect, around the target or its object
      ['const o = { m() {} };\n(o).m = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\n(o as any).m = 1;\nexport const f = () => o.m();', 'm', 'typescript', true],
      ['const o = { m() {} };\n(<any>o).m = 1;\nexport const f = () => o.m();', 'm', 'typescript', true],
      ['const o = { m() {} };\no!.m = 1;\nexport const f = () => o.m();', 'm', 'typescript', true],
      ['(<any>m) = 1;\nexport const f = () => m();', 'm', 'typescript', true],
      ['export class C {\n  k() {}\n  run() { (this).k = 1; return this.k(); }\n}', 'k', 'javascript', true],
      // a key that cannot be decoded may be any member; it never stops the extraction
      ['const o = { m() {} };\no["\\u{110000}"] = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no["\\155"] = 1;\nexport const f = () => o.m();', 'm', 'javascript', true],
      ['const o = { m() {} };\no["\\156"] = 1;\nexport const f = () => o.m();', 'm', 'javascript', false],
    ];
    const wrong: string[] = [];
    for (const [code, name, grammar, written] of rows) {
      const call = await callIn(code, name, grammar);
      if (!call) { wrong.push(`${code}: no call`); continue; }
      if (Boolean(call.written) !== written) wrong.push(`${code}: written=${Boolean(call.written)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('W1: an enum member binds under every name form — identifier, string, escaped string, computed string', async () => {
    const rows: Array<[string, boolean]> = [
      ['export enum E { m = 1, n = m() }', true],
      ['export enum E { "m" = 1, n = m() }', true],
      ["export enum E { 'm' = 1, n = m() }", true],
      ['export enum E { "\\u006d" = 1, n = m() }', true],
      ['export enum E { "\\u{6d}" = 1, n = m() }', true],
      ['export enum E { "\\x6d" = 1, n = m() }', true],
      ['export enum E { ["m"] = 1, n = m() }', true],
      ['export enum E { "mm" = 1, n = m() }', false],
      ['export enum E { a = m() }', false],
    ];
    const wrong: string[] = [];
    for (const [code, shadowed] of rows) {
      const call = await callIn(code, 'm', 'typescript');
      if (!call) { wrong.push(`${code}: no call`); continue; }
      if (Boolean(call.shadowed) !== shadowed) wrong.push(`${code}: shadowed=${Boolean(call.shadowed)}`);
    }
    expect(wrong).toEqual([]);
  });
  it('a constant key decodes to exactly the runtime string, or to nothing — never to a wrong one', async () => {
    // Pieces a string or template literal can hold; every combination is checked
    // against the JS engine itself as the oracle (sloppy mode: legacy octal is legal).
    const pieces = ['m', '\\m', '\\155', '\\1555', '\\0', '\\01', '\\8', '\\9', '\\x6d', '\\x6', '\\u006d', '\\u6d',
      '\\u{6d}', '\\u{10FFFF}', '\\u{110000}', '\\u{}', '\\n', '\\t', '\\v', '\\b', '\\f', '\\r', "\\'", '\\"', '\\`', '\\\\',
      '\\\n', '\\\r\n', '\\ ', 'é', '😀'];
    const oracle = (lit: string): string | undefined => {
      try { return (new Function(`return ${lit};`) as () => string)(); } catch { return undefined; }
    };
    const parser = await getServerParser('javascript');
    const wrong: string[] = [];
    for (const a of pieces) for (const b of pieces) for (const q of ['"', "'", '`']) {
      const lit = `${q}${a}${b}${q}`;
      const expected = oracle(lit);
      const tree = parser.parse(`x = ${lit};\n`)!;
      try {
        const node = tree.rootNode.descendantsOfType(q === '`' ? 'template_string' : 'string')[0] ?? null;
        if (!node || node.hasError) continue; // the grammar rejects it: not a constant key either way
        let got: string | undefined;
        try { got = constantString(node); } catch (e) { wrong.push(`${lit}: threw ${(e as Error).message}`); continue; }
        if (got !== undefined && got !== expected) wrong.push(`${lit}: ${JSON.stringify(got)} ≠ ${JSON.stringify(expected)}`);
      } finally {
        tree.delete();
      }
    }
    expect(wrong).toEqual([]);
  });

  it('an undecodable key in a file never stops the index build', async () => {
    await write('bad.js', 'const o = { m() { return 1; } };\no["\\u{110000}"] = 1;\nexport function f() { return o.m(); }\n');
    const file = (await getCodeIndex(cwd)).files.get('bad.js')!;
    expect(file.intraCalls.map(e => `${e.from} -> ${e.to}${e.byName ? ' ~' : ''}`)).toEqual(['f -> o>m ~']);
  });
});

