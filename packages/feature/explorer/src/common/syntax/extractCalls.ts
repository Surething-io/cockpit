/**
 * Tree-sitter extraction of call sites and import bindings.
 *
 * Two pieces feed the function-level call graph in `codeIndex`:
 *
 *   1. `extractRawCalls` — every `call_expression` in the file, reduced
 *      to a (calleeName, line) pair. We deliberately keep this lossy:
 *      the resolution step in `codeIndex` decides whether a callee name
 *      refers to a local symbol or an imported one, so we don't try to
 *      be clever here.
 *
 *   2. `extractImportBindings` — for each import statement, the local
 *      name → (specifier, imported name) mapping. Used to resolve
 *      `foo()` against `import { foo } from '@/lib'`.
 *
 * Scope: TypeScript / JavaScript family (ts / tsx / js / jsx). Other
 * grammars (Python, Go …) would need their own extractors — adding them
 * later is a per-grammar visitor, not a parallel rewrite.
 */

import type { Node } from 'web-tree-sitter';
import { tupleKey } from './tupleKey';

export interface ImportBinding {
  /** Module specifier — e.g. `react`, `@/lib/foo`, `./bar`.
   * Empty for an explicit export of a binding in the current module. */
  specifier: string;
  /** Name as exported from the module: `useState`, the symbol name from
   *  named imports, `default` for default imports, `*` for namespace. */
  importedName: string;
  /** Local alias used inside this file. Defaults to `importedName`
   *  unless `import { foo as bar }`. */
  localName: string;
  /** When true, this binding publishes the name to consumers of
   *  THIS file (i.e. `export { foo } from '../../server/codeMap/...'` in JS/TS, `pub use
   *  foo::Bar;` in Rust). The resolver follows the chain when looking
   *  up `foo` against this file: a local symbol takes precedence,
   *  then we check `bindings.find(b => b.localName === foo &&
   *  b.isReexport)` and recurse to its `specifier`. Default `false`
   *  for plain `import { foo } from '../../server/codeMap/...'` — those are local-scope
   *  only and never visible to upstream consumers.
   *
   *  JS/TS also uses this for explicit local exports (specifier='') and
   *  wildcard forwarding (localName=importedName='*').
   *
   *  Languages without a reexport concept (Python / Go) always emit
   *  `false` (or omit). Folding reexports into the binding shape is
   *  what lets us drop the separate `Reexport` type and
   *  `IndexedFile.reexports` field once handlers own extraction
   *  end-to-end (P1+). */
  isReexport?: boolean;
}

export interface RawCall {
  /** The leaf identifier of the call expression's `function` field —
   *  for `foo()` it's `foo`, for `foo.bar()` it's `bar`. The resolver
   *  in `codeIndex` shadow-checks against local symbols and import
   *  bindings using this name alone, then falls back to receiver-based
   *  resolution (see `receiverName`) if those miss. */
  calleeName: string;
  /** 1-based line number of the call site, used to find the enclosing
   *  symbol (caller function/method). */
  line: number;
  /** Leftmost identifier of the member chain when the callee is a
   *  member expression. For `foo()` undefined, for `obj.bar()` it's
   *  `obj`, for `a.b.c()` it's `a`. The resolver uses this to handle
   *  three patterns the leaf-only lookup misses:
   *    - namespace imports:    `import * as ns from '../../server/codeMap/x'; ns.foo()`
   *    - static class methods: `import { Cls } from '../../server/codeMap/y'; Cls.warn()`
   *    - imported object props (Tier 2): `import { api } from '../../server/codeMap/z'; api.fetchUser()`
   *  Skipped for `this.foo()` and `super.foo()` (already handled by
   *  the leaf path matching class members) and for chains whose root
   *  isn't a plain identifier (`getThing().foo()` etc — unresolvable
   *  without type info). */
  receiverName?: string;
  /** The form of a member call whose receiver is NOT a plain identifier, so
   *  that each form can be resolved by its own rule (see the TS handler):
   *    - `this`       — `this.m()`: a method of the enclosing class / object
   *    - `super`      — `super.m()`: a method of a base class the index does not know
   *    - `expression` — `this.x.m()`, `make().m()`, `a[0].m()`: receiver type unknown
   *  Undefined for a bare `m()` and for identifier-rooted chains (`receiverName`). */
  receiverKind?: 'this' | 'super' | 'expression';
  /** A bare call whose name some enclosing scope binds — a parameter, a local
   *  const / let / var, an inner function or class, a catch or for-of binding.
   *  It cannot be the file-level function or import of that name, and the
   *  index has no symbol for the local binding, so it resolves to nothing. */
  shadowed?: true;
  /** For `this.m()`: the indexed object `this` is bound to — a top-level class
   *  or object literal — by its symbol name, read from the syntax tree. Absent
   *  when `this` belongs to anything the index has no symbol for (a plain
   *  function, a nested object or class): then the call resolves to nothing. */
  thisOwner?: string;
  /** For an identifier-rooted chain (`receiverName`): its member depth —
   *  `lib.f()` is 1, `lib.a.f()` is 2. Only depth 1 can be exact (W3). */
  receiverDepth?: number;
  /** The `receiverName` root is bound by an enclosing scope (a parameter, a
   *  local …), so it is not the import of that name. */
  receiverShadowed?: true;
  /** The call sits in a dynamic scope — inside `with`, or in a function that
   *  calls `eval` directly — where bindings cannot be read from the source:
   *  whatever it resolves to is a guess. */
  dynamicScope?: true;
  /** For `this.m()`: `this` is the class itself (a static method, static field
   *  or static block), so it reaches static members only. */
  thisStatic?: true;
  /** The name or member the call goes through is written somewhere in the file
   *  (`m = …`, `o.m = …`, `this.m = …`, `m++`), so it may not hold the
   *  declaration when the call runs: whatever it resolves to is a guess. */
  written?: true;
}

// Re-exports are now modelled as ImportBindings with `isReexport: true`
// (see the type above). The legacy `Reexport` interface used to live
// here as a separate shape; it was folded into ImportBinding once the
// LanguageHandler abstraction landed, so reexports flow through the
// same per-file array as regular imports — distinguished only by the
// flag — and the IndexedFile schema dropped its parallel `reexports`
// field.
//
// Forms covered (JS/TS):
//   `export { foo } from '<spec>'`            → localName='foo', importedName='foo', isReexport=true
//   `export { foo as bar } from '<spec>'`     → localName='bar', importedName='foo', isReexport=true
//   `export { default as foo } from '<spec>'` → localName='foo', importedName='default', isReexport=true
//
//   `export * from '<spec>'`                 → localName='*', importedName='*'
//   `export { foo }` / `export function foo` → specifier='', localName='foo'
// Wildcard names are resolved on demand; no expanded export table is retained.

/**
 * Walk the tree and collect every `call_expression`. For each, record
 * the callee's leaf identifier and the call site's line number.
 *
 * Member-expression callees (`a.b.c()`) collapse to the deepest
 * property name (`c`). This is intentional: it matches how a reader
 * scans the code, and the cross-file resolver downstream looks up
 * names — not chains — against import bindings.
 *
 * `new X()` is NOT counted (those are `new_expression`, not
 * `call_expression`) — for the architecture map this is fine; we'd
 * pick up `factory()` calls but not constructor invocations. The
 * majority of cross-file collaboration in modern TS goes through
 * function imports anyway.
 *
 * JSX usage IS counted: `<Foo />` and `<Foo>...</Foo>` are tagged as
 * call sites against the component's name. React's compile model is
 * literally `Foo()`; treating the JSX form as an equivalent call lets
 * the architecture map answer "where is component X used?" the same
 * way it answers "where is function X called?" — invaluable on React
 * codebases where almost all cross-file dependency goes through JSX.
 * Lowercase tags (`<div>`, `<span>`, …) and namespaced tags
 * (`<svg:rect>`) are filtered out — those are HTML / SVG, not user
 * components.
 */
export function extractRawCalls(root: Node): RawCall[] {
  const out: RawCall[] = [];
  const bindings = new Map<string, ReadonlySet<string>>(); // per extraction: each scope computed once
  const evalScopes = new Map<string, boolean>(); // per extraction: does a scope call eval directly
  const writeSets = writtenNames(root); // per extraction: names and `x.m` members assigned anywhere
  const writes = {
    names: writeSets.names,
    member: (object: string, key: string) => writeSets.members.has(tupleKey(object, key)) || writeSets.members.has(tupleKey(object)),
  };
  function visit(node: Node) {
    // JS/TS: `foo()` / `obj.bar()` — node type is `call_expression`.
    // Python: same concept, different node type (`call`). Both expose
    // the callee under the `function` field, so the leaf-name extractor
    // doesn't care which language produced it.
    if (node.type === 'call_expression' || node.type === 'call') {
      const fn = node.childForFieldName('function');
      const name = calleeLeafName(fn);
      if (name) {
        const receiverName = receiverRootName(fn);
        const receiverKind = receiverName ? undefined : receiverKindOf(fn);
        const bare = fn?.type === 'identifier';
        const thisBinding = receiverKind === 'this' ? thisBindingOf(node) : undefined;
        const thisOwner = thisBinding?.owner;
        const receiverDepth = receiverName ? memberDepth(fn) : undefined;
        const written = bare ? writes.names.has(name)
          : receiverName ? (receiverDepth === 1 && writes.member(receiverName, name)) || writes.names.has(receiverName)
            : receiverKind === 'this' ? writes.member('this', name) || (!!thisOwner && writes.member(thisOwner, name))
              : false;
        out.push({
          calleeName: name,
          line: node.startPosition.row + 1,
          ...(receiverName ? { receiverName, receiverDepth } : {}),
          ...(receiverKind ? { receiverKind } : {}),
          ...(bare && boundInEnclosingScope(node, name, bindings) ? { shadowed: true as const } : {}),
          ...(receiverName && boundInEnclosingScope(node, receiverName, bindings) ? { receiverShadowed: true as const } : {}),
          ...(thisOwner ? { thisOwner } : {}),
          ...(thisBinding?.isStatic ? { thisStatic: true as const } : {}),
          ...(inDynamicScope(node, evalScopes) ? { dynamicScope: true as const } : {}),
          ...(written ? { written: true as const } : {}),
        });
      }
    } else if (
      node.type === 'jsx_opening_element' ||
      node.type === 'jsx_self_closing_element'
    ) {
      const nameNode = node.childForFieldName('name');
      const member = jsxMember(nameNode);
      const name = member ? member.leaf : jsxComponentName(nameNode);
      if (name) {
        // `<Foo.Bar/>` is `Foo.Bar()`: an identifier-rooted member call, resolved
        // by the same rules as one (W3 for an import root, a guess otherwise).
        out.push({
          calleeName: name,
          line: node.startPosition.row + 1,
          ...(member
            ? {
              receiverName: member.root, receiverDepth: member.depth,
              ...(boundInEnclosingScope(node, member.root, bindings) ? { receiverShadowed: true as const } : {}),
            }
            : boundInEnclosingScope(node, name, bindings) ? { shadowed: true as const } : {}),
          ...(inDynamicScope(node, evalScopes) ? { dynamicScope: true as const } : {}),
          ...((member ? writes.names.has(member.root) || (member.depth === 1 && writes.member(member.root, name)) : writes.names.has(name))
            ? { written: true as const } : {}),
        });
      }
    }
    for (let i = 0; i < node.childCount; i++) {
      const c = node.child(i);
      if (c) visit(c);
    }
  }
  visit(root);
  return out;
}

/**
 * Walk a member-expression callee leftward to the leftmost identifier —
 * the "receiver root" of an `obj.foo.bar()` chain.
 *
 *   foo()                  → undefined  (not a member expression)
 *   obj.foo()              → "obj"
 *   a.b.c.d()              → "a"
 *   this.foo() / super.x() → undefined  (intentional: these are
 *                                       resolved via the leaf path's
 *                                       local-symbol lookup against
 *                                       class members)
 *   getThing().foo()       → undefined  (root is a call, not an
 *                                       identifier — without type info
 *                                       we can't resolve)
 *
 * Returning `undefined` means "no receiver-based resolution available".
 * The resolver still tries the leaf-name path; if both fail the call
 * is dropped (or surfaced as an unresolvable METHOD pin when the
 * receiver IS resolvable but the leaf isn't found in the target file).
 */
function receiverRootName(node: Node | null): string | undefined {
  if (!node) return undefined;
  // Only member expressions have a meaningful receiver chain.
  if (node.type !== 'member_expression' && node.type !== 'attribute') {
    return undefined;
  }
  let cur: Node | null = node;
  while (cur) {
    if (cur.type === 'identifier') return cur.text;
    // `this` / `super` are handled by the existing local-symbol path
    // (class methods are flattened into flatSymbols); receiver-based
    // lookup would just duplicate that path with worse precision.
    if (cur.type === 'this' || cur.type === 'super') return undefined;
    if (cur.type === 'member_expression' || cur.type === 'attribute') {
      cur = cur.childForFieldName('object');
      continue;
    }
    // Anything else at the leftmost position (call_expression,
    // parenthesized_expression, etc.) is unresolvable without type info.
    return undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// JS/TS scope: is a bare name bound by an enclosing scope (not the module's)?
// Node types are tree-sitter-javascript / -typescript; other grammars' nodes
// never match, so their calls are never marked shadowed.
// ---------------------------------------------------------------------------

// The ECMAScript scopes that can bind a bare name between a call and the
// module, each with the bindings it introduces (callResolution.test.ts holds
// the same table as a contract):
//
//   function            parameters (all forms) and a function expression's own
//                       name — for code in its parameter list; code in its body
//                       also sees the body's hoisted `var`s (a separate scope:
//                       a default value cannot see a body `var`)
//   class static block  its hoisted `var`s
//   block / function    `let` / `const` / `var` / function / class declared
//     body                directly in it
//   switch              declarations of every case, one scope for all cases
//   for head            `let` / `const` / `var` in `for (…;;)`, and a declared
//                       `for (… in / of …)` binding
//   catch               its parameter
//   class               a class's own name, inside the class
//   enum body           its members' names, for the members' initializers
//   function (non-arrow) the implicit `arguments`, in its parameters and body
//
// `var` also hoists out of nested blocks and for heads to the nearest function
// or static block.
const FUNCTION_NODES = new Set([
  'function_declaration', 'function_expression', 'function', 'arrow_function', 'method_definition',
  'generator_function_declaration', 'generator_function',
]);
const VAR_SCOPE_NODES = new Set([...FUNCTION_NODES, 'class_static_block']);
/**
 * Every declaration node of the JS/TS grammars, classified: does it introduce a
 * runtime binding (which shadows an outer name) or only a type? A test reads
 * all declaration node types from the grammars and fails on any not listed
 * here, so a grammar update cannot silently add an unhandled binding form.
 */
export const DECLARATION_BINDINGS: Readonly<Record<string, 'binds' | 'type-only'>> = {
  lexical_declaration: 'binds', variable_declaration: 'binds', using_declaration: 'binds',
  function_declaration: 'binds', generator_function_declaration: 'binds', function_signature: 'binds',
  class_declaration: 'binds', abstract_class_declaration: 'binds', enum_declaration: 'binds',
  internal_module: 'binds', module: 'binds', import_alias: 'binds', ambient_declaration: 'binds',
  interface_declaration: 'type-only', type_alias_declaration: 'type-only',
};

/** Names a declaration (see DECLARATION_BINDINGS) binds at runtime. */
function declarationNames(decl: Node): string[] {
  if (DECLARATION_BINDINGS[decl.type] !== 'binds') return [];
  switch (decl.type) {
    case 'lexical_declaration': case 'variable_declaration': case 'using_declaration':
      return declaratorNames(decl);
    case 'import_alias': { const alias = decl.namedChild(0); return alias?.type === 'identifier' ? [alias.text] : []; }
    case 'ambient_declaration': { const inner = decl.namedChild(0); return inner ? declarationNames(inner) : []; } // `declare …`
    default: {
      const name = decl.childForFieldName('name');
      return name && (name.type === 'identifier' || name.type === 'type_identifier') ? [name.text] : [];
    }
  }
}
const sameNode = (a: Node | null | undefined, b: Node) =>
  !!a && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;

/** Names a parameter list binds: plain, destructured, defaulted and rest parameters. */
function parameterNames(params: Node | null): string[] {
  if (!params) return [];
  if (params.type === 'identifier') return [params.text]; // `x => …`
  return params.namedChildren.flatMap(p => {
    if (!p) return [];
    const pattern = p.type === 'required_parameter' || p.type === 'optional_parameter' ? p.childForFieldName('pattern') : p;
    return pattern ? patternBindingNames(pattern) : [];
  });
}

/** Names `let` / `const` / `var` declarators bind. */
function declaratorNames(decl: Node): string[] {
  return decl.namedChildren.flatMap(d => {
    const name = d?.type === 'variable_declarator' ? d.childForFieldName('name') : null;
    return name ? patternBindingNames(name) : [];
  });
}

/** A declared `for (const|let|var x in / of …)` binding; none for `for (x of …)`. */
function forInDeclared(stmt: Node): { kind: string; names: string[] } | null {
  const kind = stmt.childForFieldName('kind')?.text;
  const left = stmt.childForFieldName('left');
  return kind && left ? { kind, names: patternBindingNames(left) } : null;
}

/** `var`s anywhere in a var scope's body, not inside nested var scopes (hoisting). */
function hoistedVarNames(body: Node | null): string[] {
  if (!body) return [];
  const out: string[] = [];
  const visit = (n: Node) => {
    if (n.type === 'variable_declaration') out.push(...declaratorNames(n));
    if (n.type === 'for_in_statement') {
      const d = forInDeclared(n);
      if (d?.kind === 'var') out.push(...d.names);
    }
    for (const c of n.namedChildren) if (c && !VAR_SCOPE_NODES.has(c.type)) visit(c);
  };
  visit(body);
  return out;
}

/** The declaration a statement holds, through its wrappers: `export …`
 *  (inside a namespace) and the expression statement `namespace n {}` parses
 *  as. `declare …` is itself a declaration (ambient_declaration). */
function unwrapDeclaration(statement: Node): Node {
  let cur = statement;
  for (;;) {
    if (cur.type === 'export_statement') {
      const inner = cur.childForFieldName('declaration')
        ?? cur.namedChildren.find(c => !!c && (c.type in DECLARATION_BINDINGS || c.type === 'expression_statement')) ?? null;
      if (!inner) return cur;
      cur = inner;
    } else if (cur.type === 'expression_statement' && cur.namedChild(0)?.type === 'internal_module') {
      cur = cur.namedChild(0)!;
    } else {
      return cur;
    }
  }
}

/** Declarations directly in a statement list, through their wrappers. */
function declaredIn(statements: Node): string[] {
  return statements.namedChildren.flatMap(c => (c ? declarationNames(unwrapDeclaration(c)) : []));
}

/** The function whose parameter `node` decorates, when `node` is such a
 *  decorator: `run(@d(m()) x)` — evaluated where the member is defined, outside
 *  the function, with the outer bindings and the outer `this`. */
function decoratedParamFunction(node: Node): Node | null {
  if (node.type !== 'decorator') return null;
  const param = node.parent;
  if (param?.type !== 'required_parameter' && param?.type !== 'optional_parameter') return null;
  const fn = param.parent?.parent;
  return fn && FUNCTION_NODES.has(fn.type) ? fn : null;
}

/** Decorators on a function's parameters (see decoratedParamFunction). */
function parameterDecorators(fn: Node): Node[] {
  const params = fn.childForFieldName('parameters');
  return (params?.namedChildren ?? []).flatMap(p => (p?.namedChildren ?? []).filter((c): c is Node => c?.type === 'decorator'));
}

/** (from, scope) pairs from `node` out to the module. A parameter decorator is
 *  lifted out of its function: the walk resumes outside the function. Every
 *  question about a call's position — bindings, `this`, dynamic scope — walks
 *  this, so they agree on what is inside a member. */
function* outward(node: Node): Generator<[Node, Node]> {
  let from = node;
  let cur = node.parent;
  while (cur && cur.type !== 'program') {
    const fn = decoratedParamFunction(cur);
    if (fn) { from = fn; cur = fn.parent; continue; }
    yield [from, cur];
    from = cur;
    cur = cur.parent;
  }
}

/** Which part of a function / member its `from` child is: only the parameters
 *  and the body are inside it — a computed name is evaluated outside. */
function memberPosition(fn: Node, from: Node): 'params' | 'body' | 'outside' {
  if (sameNode(fn.childForFieldName('body'), from)) return 'body';
  const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
  return sameNode(params, from) ? 'params' : 'outside';
}

/** Which part of `scope` the walk came up from. The bindings visible there
 *  depend only on (scope, part), so this is also the cache key's last field:
 *  every distinction scopeBindings draws must be a distinct part here. */
function scopePart(scope: Node, from: Node): 'body' | 'params' | 'heritage' | 'other' {
  if (sameNode(scope.childForFieldName('body'), from)) return 'body';
  if (sameNode(scope.childForFieldName('parameters') ?? scope.childForFieldName('parameter'), from)) return 'params';
  if (from.type === 'class_heritage') return 'heritage';
  return 'other';
}

type ScopePart = ReturnType<typeof scopePart>;

/** Names `scope` binds for code in its `part` (see the table above). It sees
 *  only the part, never the node the walk came from, so caching by
 *  (scope, part) is exact by construction. */
function scopeBindings(scope: Node, part: ScopePart): string[] {
  if (FUNCTION_NODES.has(scope.type)) {
    // Only code in the parameters or the body is inside the function; a
    // computed method name `[m()]() {}` is evaluated outside it.
    const position = part === 'body' || part === 'params' ? part : 'outside';
    if (position === 'outside') return [];
    const own = scope.type === 'function_expression' || scope.type === 'function' || scope.type === 'generator_function'
      ? scope.childForFieldName('name') : null;
    return [
      ...parameterNames(scope.childForFieldName('parameters') ?? scope.childForFieldName('parameter')),
      ...(own ? [own.text] : []),
      ...(scope.type === 'arrow_function' ? [] : ['arguments']), // an arrow sees the outer one
      ...(position === 'body' ? hoistedVarNames(scope.childForFieldName('body')) : []),
    ];
  }
  switch (scope.type) {
    case 'class_static_block':
      return hoistedVarNames(scope.childForFieldName('body') ?? scope);
    case 'statement_block':
      return declaredIn(scope);
    case 'switch_body':
      return scope.namedChildren.flatMap(c => (c && (c.type === 'switch_case' || c.type === 'switch_default') ? declaredIn(c) : []));
    case 'for_statement': {
      const init = scope.childForFieldName('initializer');
      return init && (init.type === 'lexical_declaration' || init.type === 'variable_declaration') ? declaratorNames(init) : [];
    }
    case 'for_in_statement':
      return forInDeclared(scope)?.names ?? [];
    case 'enum_body':
      // A member's name in every form: identifier, string, escaped string, computed string.
      return scope.namedChildren.flatMap(c => {
        const name = c?.type === 'enum_assignment' ? c.namedChild(0) : c;
        if (!name) return [];
        if (name.type === 'property_identifier' || name.type === 'identifier') return [name.text];
        const value = constantString(name);
        return value !== undefined ? [value] : [];
      });
    case 'catch_clause': {
      const param = scope.childForFieldName('parameter');
      return param ? patternBindingNames(param) : [];
    }
    case 'class':
    case 'class_declaration':
    case 'abstract_class_declaration': {
      // A class's own name is bound for its body and its `extends` clause.
      const name = scope.childForFieldName('name');
      const inside = part === 'body' || part === 'heritage';
      return name && inside ? [name.text] : [];
    }
    default:
      return [];
  }
}

/** True when a scope between `node` and the module binds `name`. Bindings are
 *  memoised per scope in `cache` (one extraction): they depend only on the
 *  scope, and for a function or class on whether the call is in its body — so
 *  each scope is scanned once, not once per call inside it. */
function boundInEnclosingScope(node: Node, name: string, cache: Map<string, ReadonlySet<string>>): boolean {
  for (const [from, scope] of outward(node)) {
    // scopeBindings is a function of (scope, part) only, so that pair is the key.
    const part = scopePart(scope, from);
    const key = tupleKey(scope.startIndex, scope.endIndex, scope.type, part);
    let set = cache.get(key);
    if (!set) {
      set = new Set(scopeBindings(scope, part));
      cache.set(key, set);
    }
    if (set.has(name)) return true;
  }
  return false;
}

/** Member levels of a callee: `a.f` is 1, `a.b.f` is 2. */
function memberDepth(node: Node | null): number {
  let depth = 0;
  for (let cur = node; cur && (cur.type === 'member_expression' || cur.type === 'attribute'); cur = cur.childForFieldName('object')) depth++;
  return depth;
}

/** `eval` as a direct-eval callee: the identifier itself or only parenthesised
 *  (`(eval)(…)`); `(0, eval)(…)` and `window.eval(…)` are indirect. */
function isDirectEvalCallee(callee: Node | null): boolean {
  let cur = callee;
  while (cur?.type === 'parenthesized_expression' && cur.namedChildCount === 1) cur = cur.namedChild(0);
  return cur?.type === 'identifier' && cur.text === 'eval';
}

/** A direct `eval(…)` call in a var scope — in its parameters only, or in its
 *  parameters and body — not in nested functions (a nested member's computed
 *  name and its parameter decorators are evaluated here, so they count) and
 *  not in this scope's own parameter decorators (evaluated outside it). */
function callsEvalDirectly(scope: Node, part: 'params' | 'all'): boolean {
  const visit = (n: Node): boolean => {
    if (n.type === 'call_expression' && isDirectEvalCallee(n.childForFieldName('function'))) return true;
    return n.namedChildren.some(c => {
      if (!c || c.type === 'class_static_block') return false; // its own var scope
      if (decoratedParamFunction(c)) return false;             // evaluated outside its function
      // A nested function's parameters and body are its own scope; what it
      // evaluates outside them (a computed name, parameter decorators) runs here.
      if (FUNCTION_NODES.has(c.type)) {
        return c.namedChildren.some(p => !!p && memberPosition(c, p) === 'outside' && visit(p))
          || parameterDecorators(c).some(visit);
      }
      return visit(c);
    });
  };
  if (!FUNCTION_NODES.has(scope.type)) return scope.namedChildren.some(c => !!c && visit(c));
  return scope.namedChildren.some(c => {
    if (!c) return false;
    const position = memberPosition(scope, c);
    return position !== 'outside' && (part === 'all' || position === 'params') && visit(c);
  });
}

/** Inside `with`, or where a direct eval can reach: a function's parameters see
 *  an eval in the parameters; its body sees one in the parameters or the body;
 *  a computed name or decorator sees neither (memoised per scope and part). */
function inDynamicScope(node: Node, cache: Map<string, boolean>): boolean {
  for (const [from, cur] of outward(node)) {
    if (cur.type === 'with_statement') return true;
    if (!VAR_SCOPE_NODES.has(cur.type)) continue;
    const position = FUNCTION_NODES.has(cur.type) ? memberPosition(cur, from) : 'body';
    if (position === 'outside') continue;
    const part = position === 'params' ? 'params' : 'all';
    const key = tupleKey(cur.startIndex, cur.endIndex, cur.type, part);
    let hit = cache.get(key);
    if (hit === undefined) { hit = callsEvalDirectly(cur, part); cache.set(key, hit); }
    if (hit) return true;
  }
  return false;
}

/** The value of a string literal or a substitution-free template, exactly as
 *  the engine reads it, or undefined when that cannot be proven (a
 *  substitution, an escape this does not decode, one that is a syntax error).
 *  callResolution.test.ts checks every escape form against the engine. */
export function constantString(node: Node | null): string | undefined {
  if (!node) return undefined;
  if (node.type === 'computed_property_name') return constantString(node.namedChild(0));
  if (node.type !== 'string' && node.type !== 'template_string') return undefined;
  const template = node.type === 'template_string';
  let out = '';
  for (const c of node.namedChildren) {
    if (!c) continue;
    if (c.type === 'string_fragment') { out += c.text; continue; }
    if (c.type !== 'escape_sequence') return undefined; // a template substitution: not constant
    const decoded = decodeEscape(c.text, template);
    if (decoded === undefined) return undefined;
    out += decoded;
  }
  return out;
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' };

/** One escape token (`\` + its body) per ECMAScript, or undefined when the
 *  token is not a valid escape there (templates allow no legacy octal). */
function decodeEscape(token: string, template: boolean): string | undefined {
  const body = token.slice(1);
  const c = body[0];
  if (c === undefined) return undefined;
  if (body === '\n' || body === '\r' || body === '\r\n' || body === ' ' || body === ' ') return ''; // line continuation
  if (c === 'u') {
    const m = /^u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))$/.exec(body);
    if (!m) return undefined;
    const cp = parseInt(m[1] ?? m[2]!, 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : undefined;
  }
  if (c === 'x') {
    const m = /^x([0-9a-fA-F]{2})$/.exec(body);
    return m ? String.fromCharCode(parseInt(m[1]!, 16)) : undefined;
  }
  if (c >= '0' && c <= '9') {
    if (body === '0') return '\0';
    if (template) return undefined; // legacy octal, \8 and \9 are syntax errors in a template
    if (c === '8' || c === '9') return body;
    const m = /^([0-3][0-7]{0,2}|[4-7][0-7]?)([\s\S]*)$/.exec(body);
    return m ? String.fromCharCode(parseInt(m[1]!, 8)) + m[2] : undefined;
  }
  if (body.length !== 1) return undefined;
  return SIMPLE_ESCAPES[c] ?? c; // `\'` → `'`, `\q` → `q`
}

/** Wrappers with no runtime effect: parentheses and type-only syntax. */
const NO_RUNTIME_WRAPPERS = new Set(['parenthesized_expression', 'as_expression', 'satisfies_expression', 'non_null_expression', 'type_assertion']);

/** The expression inside every no-runtime wrapper (`(x)`, `x as T`, `<T>x`, `x!`). */
function unwrapExpression(node: Node | null): Node | null {
  let cur = node;
  while (cur && NO_RUNTIME_WRAPPERS.has(cur.type)) {
    cur = cur.type === 'type_assertion' ? cur.namedChild(cur.namedChildCount - 1) : cur.namedChild(0);
  }
  return cur;
}

/** Names and one-level members (`x.m`, `this.m`) written anywhere in the file:
 *  every target of an assignment, compound assignment, `++` / `--` or a bare
 *  `for (… in / of …)` head, through every target form — parentheses, type
 *  wrappers, array and object patterns with defaults and rests, `x.m`,
 *  `x["m"]`. A computed key (`x[k] = …`) may write any member: `x.*`. */
function writtenNames(root: Node): { names: Set<string>; members: Set<string> } {
  const names = new Set<string>();
  const members = new Set<string>();
  const record = (written: Node | null): void => {
    const target = unwrapExpression(written);
    if (!target) return;
    switch (target.type) {
      case 'identifier': case 'shorthand_property_identifier_pattern':
        names.add(target.text); return;
      case 'member_expression': case 'subscript_expression': {
        const object = unwrapExpression(target.childForFieldName('object'));
        if (object?.type !== 'identifier' && object?.type !== 'this') return;
        const key = target.type === 'member_expression'
          ? target.childForFieldName('property')?.text
          : constantString(target.childForFieldName('index'));
        // A key the syntax can't pin down writes every member: the one-field key.
        members.add(key === undefined ? tupleKey(object.text) : tupleKey(object.text, key));
        return;
      }
      case 'array_pattern':
        for (const c of target.namedChildren) record(c);
        return;
      case 'object_pattern':
        for (const c of target.namedChildren) {
          if (!c) continue;
          if (c.type === 'pair_pattern') record(c.childForFieldName('value'));
          else if (c.type === 'object_assignment_pattern') record(c.childForFieldName('left'));
          else record(c);
        }
        return;
      case 'assignment_pattern': record(target.childForFieldName('left')); return;
      case 'rest_pattern': record(target.namedChild(0)); return;
    }
  };
  const visit = (n: Node) => {
    if (n.type === 'assignment_expression' || n.type === 'augmented_assignment_expression') record(n.childForFieldName('left'));
    else if (n.type === 'update_expression') record(n.childForFieldName('argument'));
    else if (n.type === 'for_in_statement' && !n.childForFieldName('kind')) record(n.childForFieldName('left'));
    for (const c of n.namedChildren) if (c) visit(c);
  };
  visit(root);
  return { names, members };
}

// ---------------------------------------------------------------------------
// JS/TS `this`: the object a `this.m()` call's `this` is bound to.
// ---------------------------------------------------------------------------

const CLASS_NODES = new Set(['class_declaration', 'class', 'abstract_class_declaration']);
const OWN_THIS_FUNCTIONS = new Set([
  'function_declaration', 'function_expression', 'function', 'generator_function_declaration', 'generator_function',
]);

/** A declaration at module level (directly, or under `export`). */
function isTopLevel(node: Node): boolean {
  const parent = node.parent;
  return parent?.type === 'program' || (parent?.type === 'export_statement' && parent.parent?.type === 'program');
}

/** Symbol name of a class the index has (a top-level declaration), else undefined. */
function indexedClassName(cls: Node): string | undefined {
  return cls.type !== 'class' && isTopLevel(cls) ? cls.childForFieldName('name')?.text : undefined;
}

/** Symbol name of an object literal the index has (`const o = { … }` at module level), else undefined. */
function indexedObjectName(obj: Node): string | undefined {
  const declarator = obj.parent;
  if (declarator?.type !== 'variable_declarator') return undefined;
  const decl = declarator.parent;
  const name = declarator.childForFieldName('name');
  return decl && name?.type === 'identifier' && isTopLevel(decl) ? name.text : undefined;
}

/** The class a class body or member belongs to, if the index has it. */
function classOwner(classBody: Node | null): string | undefined {
  const cls = classBody?.type === 'class_body' ? classBody.parent : null;
  return cls && CLASS_NODES.has(cls.type) ? indexedClassName(cls) : undefined;
}

/** Arrows pass `this` through; inside a member's parameters or body, a class
 *  member binds its class and an object method its object; a field value and
 *  a static block bind the class; a plain function binds its own `this`
 *  (unknown here). A computed name, a member or parameter decorator and
 *  `extends` are evaluated outside the member, with the outer `this` — the walk
 *  goes on past them. `isStatic`: `this` is the class itself (static member,
 *  static field, static block), not an instance. */
function thisBindingOf(node: Node): { owner?: string; isStatic: boolean } | undefined {
  const isStaticMember = (member: Node) => member.children.some(c => c?.type === 'static');
  for (const [from, cur] of outward(node)) {
    if (cur.type === 'arrow_function') continue;
    if (OWN_THIS_FUNCTIONS.has(cur.type)) {
      if (memberPosition(cur, from) === 'outside') continue;
      // `{ a: function () { this.m() } }`: a function-valued property is a method of its object.
      const pair = cur.parent;
      if (pair?.type === 'pair' && sameNode(pair.childForFieldName('value'), cur) && pair.parent?.type === 'object') {
        return { owner: indexedObjectName(pair.parent), isStatic: false };
      }
      return undefined;
    }
    if (cur.type === 'method_definition') {
      if (memberPosition(cur, from) === 'outside') continue; // computed name
      const container = cur.parent;
      return container?.type === 'object'
        ? { owner: indexedObjectName(container), isStatic: false }
        : { owner: classOwner(container), isStatic: isStaticMember(cur) };
    }
    if (cur.type === 'public_field_definition' || cur.type === 'field_definition') {
      if (sameNode(cur.childForFieldName('value'), from)) return { owner: classOwner(cur.parent), isStatic: isStaticMember(cur) };
      continue; // computed field name
    }
    if (cur.type === 'class_static_block') return { owner: classOwner(cur.parent), isStatic: true };
    // class_body reached from a decorator, class_heritage: outside any member.
  }
  return undefined;
}

/** See `RawCall.receiverKind`; undefined when the callee is not a member call. */
function receiverKindOf(node: Node | null): RawCall['receiverKind'] {
  if (!node || (node.type !== 'member_expression' && node.type !== 'attribute')) return undefined;
  const object = node.childForFieldName('object');
  if (object?.type === 'this') return 'this';
  if (object?.type === 'super') return 'super';
  return 'expression';
}

function calleeLeafName(node: Node | null): string | null {
  if (!node) return null;
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier') {
    return node.text;
  }
  // JS/TS: `obj.foo()` exposes a `member_expression` callee.
  // Python:  `obj.foo()` exposes an `attribute` callee. Both have the
  // accessed property under the `property` / `attribute` field name.
  if (node.type === 'member_expression') {
    const prop = node.childForFieldName('property');
    return prop?.text ?? null;
  }
  if (node.type === 'attribute') {
    const prop = node.childForFieldName('attribute');
    return prop?.text ?? null;
  }
  // JS/TS `f()()` / `this.m()()`: the outer call calls a returned value, not
  // `f` / `m` — the inner call is its own call_expression and is visited on
  // its own. Python's `call` keeps the shallow fall-through.
  if (node.type === 'call') {
    return calleeLeafName(node.childForFieldName('function'));
  }
  return null;
}

/**
 * Resolve a JSX element's `name` field to the binding that needs to be
 * import-resolved. Returns null for HTML/SVG tags (lowercase first
 * letter, by React convention) and for namespaced tags.
 *
 * `<Foo />`        → "Foo"
 * `<Foo.Bar />`    → "Foo"   (Foo is the imported binding; Bar is a
 *                              property accessed at runtime)
 * `<Foo.Bar.Baz/>` → "Foo"   (recursive walk to the leftmost identifier)
 * `<div />`        → null    (lowercase = HTML)
 * `<svg:rect />`   → null    (XML namespace, never a user component)
 */
/** `<A.B.C/>`: root identifier `A`, leaf `C`, member depth 2; null for a plain name. */
function jsxMember(node: Node | null): { root: string; leaf: string; depth: number } | null {
  if (node?.type !== 'member_expression' && node?.type !== 'jsx_member_expression') return null;
  const leaf = node.childForFieldName('property') ?? node.namedChild(node.namedChildCount - 1);
  let depth = 0;
  let cur: Node | null = node;
  while (cur && (cur.type === 'member_expression' || cur.type === 'jsx_member_expression')) {
    depth++;
    cur = cur.childForFieldName('object') ?? cur.namedChild(0);
  }
  return leaf && cur?.type === 'identifier' ? { root: cur.text, leaf: leaf.text, depth } : null;
}

function jsxComponentName(node: Node | null): string | null {
  if (!node) return null;
  if (node.type === 'identifier') {
    return /^[A-Z]/.test(node.text) ? node.text : null;
  }
  // tree-sitter typescript exposes both `member_expression` and
  // `jsx_member_expression` depending on grammar version; handle both.
  if (node.type === 'member_expression' || node.type === 'jsx_member_expression') {
    const obj = node.childForFieldName('object') ?? node.namedChild(0);
    return jsxComponentName(obj);
  }
  return null;
}

/**
 * Extract every import statement in the file and yield one binding per
 * local name introduced. Side-effect-only imports (`import 'x'`) yield
 * zero bindings. Both JS/TS and Python import shapes are handled.
 *
 * JS/TS forms:
 *   - `import Foo from 'x'`            → default
 *   - `import * as ns from 'x'`        → namespace
 *   - `import { a, b as c } from 'x'`  → named (with alias)
 *   - mixed: `import Foo, { a } from 'x'`
 *
 * Python forms:
 *   - `import a.b`                     → namespace, localName = `a` (the
 *                                          first segment, since that's the
 *                                          name introduced into scope)
 *   - `import a.b as c`                → namespace, localName = `c`
 *   - `from a.b import x`              → named  (`x`)
 *   - `from a.b import x as y`         → named  (`y` aliasing `x`)
 *   - `from . import x` / `from ..pkg import x` → relative; specifier
 *     keeps the dots so the resolver can walk up from the caller.
 *
 * Star imports (`from a import *`) yield a single namespace binding
 * keyed under `'*'` so the resolver can attach call edges against the
 * whole module on demand.
 */
export function extractImportBindings(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (let i = 0; i < root.namedChildCount; i++) {
    const n = root.namedChild(i);
    if (!n) continue;
    if (n.type === 'import_statement') {
      // JS/TS form first; Python's `import x.y` also lands here but has
      // a different shape (no `source` field, no import_clause).
      const src = n.childForFieldName('source');
      if (src) {
        extractJsTsBindings(n, src, out);
      } else {
        extractPythonImportBindings(n, out);
      }
    } else if (n.type === 'import_from_statement') {
      extractPythonFromBindings(n, out);
    }
  }
  return out;
}

/**
 * Python bindings including imports inside function and class bodies — a common
 * way to break import cycles (`def f(): from .web import g; g()`). Top-level
 * bindings win a name clash; a nested one is visible file-wide here, a small
 * over-approximation of Python's function scope that lets its calls resolve.
 */
export function extractPythonImportBindingsDeep(root: Node): ImportBinding[] {
  const out = extractImportBindings(root);
  const bound = new Set(out.map((b) => b.localName));
  const stack: Node[] = [];
  for (let i = 0; i < root.namedChildCount; i++) {
    const n = root.namedChild(i);
    if (n && n.type !== 'import_statement' && n.type !== 'import_from_statement') stack.push(n);
  }
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === 'import_statement' || n.type === 'import_from_statement') {
      const nested: ImportBinding[] = [];
      if (n.type === 'import_statement') extractPythonImportBindings(n, nested);
      else extractPythonFromBindings(n, nested);
      for (const b of nested) if (!bound.has(b.localName)) { bound.add(b.localName); out.push(b); }
      continue;
    }
    for (let i = 0; i < n.namedChildCount; i++) { const c = n.namedChild(i); if (c) stack.push(c); }
  }
  return out;
}

/** A `type` keyword directly on this node: `import type …` / `export type …`
 *  on a statement, `{ type m }` on a specifier. Such a name is erased at
 *  compile time and binds no value. */
function isTypeOnly(node: Node): boolean {
  return node.children.some(c => c?.type === 'type');
}

/** JS/TS `import ... from '<spec>'` (and side-effect imports). Only runtime
 *  bindings are recorded: a type-only import binds no value, so a call can
 *  never go through it (W3 / W4 rest on this). */
function extractJsTsBindings(n: Node, src: Node, out: ImportBinding[]): void {
  if (isTypeOnly(n)) return;
  const specifier = stripQuotes(src.text);
  let clause: Node | null = null;
  for (let j = 0; j < n.namedChildCount; j++) {
    const c = n.namedChild(j);
    if (c?.type === 'import_clause') {
      clause = c;
      break;
    }
  }
  if (!clause || isTypeOnly(clause)) return;
  for (let j = 0; j < clause.namedChildCount; j++) {
    const c = clause.namedChild(j);
    if (!c) continue;
    if (c.type === 'identifier') {
      out.push({ specifier, importedName: 'default', localName: c.text });
    } else if (c.type === 'namespace_import') {
      const id = firstNamedChildOfType(c, 'identifier');
      if (id) out.push({ specifier, importedName: '*', localName: id.text });
    } else if (c.type === 'named_imports') {
      for (let k = 0; k < c.namedChildCount; k++) {
        const spec = c.namedChild(k);
        if (!spec || spec.type !== 'import_specifier' || isTypeOnly(spec)) continue;
        const nameNode = spec.childForFieldName('name');
        const aliasNode = spec.childForFieldName('alias');
        if (nameNode) {
          out.push({
            specifier,
            importedName: nameNode.text,
            localName: aliasNode?.text ?? nameNode.text,
          });
        }
      }
    }
  }
}

/** Python `import a.b` / `import a.b as c`. The specifier is the dotted
 *  module path; the local name is either the FIRST segment (no alias —
 *  Python binds the top-level package) or the alias when present.
 *
 *  Names live under field `name`, not as positional namedChildren —
 *  multi-name forms like `import a.b, c.d` produce several `name` fields
 *  on the same statement node. */
function extractPythonImportBindings(n: Node, out: ImportBinding[]): void {
  for (let i = 0; i < n.childCount; i++) {
    const c = n.child(i);
    if (!c || n.fieldNameForChild(i) !== 'name') continue;
    if (c.type === 'dotted_name') {
      const spec = c.text;
      const local = spec.split('.')[0];
      out.push({ specifier: spec, importedName: '*', localName: local });
    } else if (c.type === 'aliased_import') {
      const name = c.childForFieldName('name');
      const alias = c.childForFieldName('alias');
      if (name?.type === 'dotted_name' && alias) {
        out.push({ specifier: name.text, importedName: '*', localName: alias.text });
      }
    }
  }
}

/** Python `from <module> import x [as y], ...` and `from . import x`.
 *
 *  - The module reference lives in field `module_name` and is either a
 *    plain `dotted_name` (absolute) or a `relative_import` wrapper
 *    (containing an `import_prefix` with the dots and an optional
 *    `dotted_name`). We reconstruct `<dots><path>` so the resolver can
 *    detect relative imports by leading-dot inspection.
 *  - Imported names live under field `name`. Each is either a
 *    `dotted_name` (`x`), an `aliased_import` (`x as y`), or the
 *    anonymous wildcard token for `from x import *`.
 */
function extractPythonFromBindings(n: Node, out: ImportBinding[]): void {
  const moduleNode = n.childForFieldName('module_name');
  let specifier = '';
  if (moduleNode) {
    if (moduleNode.type === 'dotted_name') {
      specifier = moduleNode.text;
    } else if (moduleNode.type === 'relative_import') {
      let dots = '';
      let modulePath = '';
      for (let i = 0; i < moduleNode.namedChildCount; i++) {
        const c = moduleNode.namedChild(i);
        if (!c) continue;
        if (c.type === 'import_prefix') dots = c.text;
        else if (c.type === 'dotted_name') modulePath = c.text;
      }
      specifier = dots + modulePath;
    }
  }
  if (!specifier) return;

  let sawWildcard = false;
  for (let i = 0; i < n.childCount; i++) {
    const c = n.child(i);
    if (!c) continue;
    const field = n.fieldNameForChild(i);
    // Wildcard imports register as a top-level `wildcard_import` named
    // child without the `name` field (depending on the grammar version).
    if (c.type === 'wildcard_import') {
      sawWildcard = true;
      continue;
    }
    if (field !== 'name') continue;
    if (c.type === 'dotted_name') {
      const name = c.text;
      out.push({ specifier, importedName: name, localName: name });
    } else if (c.type === 'aliased_import') {
      const name = c.childForFieldName('name');
      const alias = c.childForFieldName('alias');
      if (name?.type === 'dotted_name' && alias) {
        out.push({
          specifier,
          importedName: name.text,
          localName: alias.text,
        });
      }
    }
  }
  if (sawWildcard) {
    // `from x import *` makes every public name available without a
    // local alias. We can't enumerate them statically, but emit a
    // sentinel binding so the resolver sees there's a wildcard channel.
    out.push({ specifier, importedName: '*', localName: '*' });
  }
}

/**
 * Collect explicit local exports and forwarding bindings. Recording public
 * names prevents wildcard traversal from exposing private top-level helpers.
 * The same rows retain aliases, explicit overrides and wildcard sources.
 */
/** Names a destructuring pattern binds: `{ a, b: c, d = 1, ...e }` → a, c, d, e;
 *  `[x, , y]` → x, y. Property keys and default values bind nothing. */
export function patternBindingNames(node: Node): string[] {
  switch (node.type) {
    case 'identifier':
    case 'shorthand_property_identifier_pattern':
      return [node.text];
    case 'pair_pattern': {
      const value = node.childForFieldName('value');
      return value ? patternBindingNames(value) : [];
    }
    case 'object_assignment_pattern':
    case 'assignment_pattern': {
      const left = node.childForFieldName('left');
      return left ? patternBindingNames(left) : [];
    }
    case 'object_pattern':
    case 'array_pattern':
    case 'rest_pattern':
      return node.namedChildren.flatMap(c => (c ? patternBindingNames(c) : []));
    default:
      return [];
  }
}

export function extractReexports(root: Node): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (let i = 0; i < root.namedChildCount; i++) {
    const n = root.namedChild(i);
    if (!n || n.type !== 'export_statement') continue;
    if (isTypeOnly(n)) continue;
    const src = n.childForFieldName('source');
    const specifier = src ? stripQuotes(src.text) : '';
    const add = (localName: string, importedName = localName) => {
      out.push({ localName, importedName, specifier, isReexport: true });
    };
    // Find the `export_clause` child holding the named specifiers.
    let clause: Node | null = null;
    for (let j = 0; j < n.namedChildCount; j++) {
      const c = n.namedChild(j);
      if (c?.type === 'export_clause') {
        clause = c;
        break;
      }
    }
    if (!clause) {
      const namespace = n.namedChildren.find(c => c.type === 'namespace_export');
      if (namespace) {
        const name = namespace.namedChild(0);
        if (name) add(name.text, '*');
      } else if (src && n.children.some(c => c.type === '*')) {
        add('*');
      } else {
        const declaration = n.childForFieldName('declaration');
        if (declaration?.type === 'interface_declaration' || declaration?.type === 'type_alias_declaration') continue;
        const isDefault = n.children.some(c => c.type === 'default');
        if (declaration?.type === 'lexical_declaration' || declaration?.type === 'variable_declaration') {
          for (const declarator of declaration.namedChildren) {
            const name = declarator?.childForFieldName('name');
            // `export const { GET, PUT } = make()` exports each bound name.
            if (name) for (const bound of patternBindingNames(name)) add(bound);
          }
        } else {
          const name = declaration?.childForFieldName('name') ?? n.childForFieldName('value');
          if (name?.type === 'identifier' || name?.type === 'type_identifier') add(isDefault ? 'default' : name.text, name.text);
        }
      }
      continue;
    }
    for (let k = 0; k < clause.namedChildCount; k++) {
      const spec = clause.namedChild(k);
      if (!spec || spec.type !== 'export_specifier') continue;
      if (isTypeOnly(spec)) continue;
      const nameNode = spec.childForFieldName('name');
      const aliasNode = spec.childForFieldName('alias');
      if (!nameNode) continue;
      const originalName = nameNode.text;
      const exportedName = aliasNode?.text ?? originalName;
      // Project re-export into the unified ImportBinding shape with
      // isReexport=true. `localName` here is the name as visible to
      // consumers of THIS file (was `exportedName` in the legacy
      // Reexport type); `importedName` is the name in the source
      // file (was `originalName`).
      add(exportedName, originalName);
    }
  }
  return out;
}

function stripQuotes(s: string): string {
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) {
    return s.slice(1, -1);
  }
  return s;
}

function firstNamedChildOfType(node: Node, type: string): Node | null {
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c?.type === type) return c;
  }
  return null;
}
