/**
 * Extract reviewable symbols from a tree-sitter AST.
 *
 * "Reviewable" symbols are the units a human reads code at:
 * functions, classes (with their methods nested), interfaces, types,
 * enums, and exported top-level consts. Random expressions and
 * private internals are intentionally NOT extracted — they show up
 * via line-level diff inside their parent symbol.
 *
 * The extractor is intentionally tolerant of grammar variations across
 * TypeScript / TSX / JavaScript — it dispatches on `node.type` strings
 * shared across these grammars, and silently ignores nodes it doesn't
 * understand. tree-sitter's error-recovery means partially-broken code
 * still produces useful symbol structure.
 */

import type { Node } from 'web-tree-sitter';
import type { ExtractedSymbol, SymbolKind } from './types';
import type { GrammarId } from './languageMap';
import { extractImportBindings, patternBindingNames } from './extractCalls';

// ============================================================================
// Hash — cyrb53, a fast non-crypto hash. Used to detect "modified" symbols by
// comparing the trimmed text of before/after. Hex string for readability.
// ============================================================================

export function hashText(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((4294967296 * (2097151 & h2) + (h1 >>> 0)) >>> 0).toString(16);
}

/** Normalize whitespace so cosmetic reformatting doesn't trigger "modified". */
export function normalizeForHash(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

// ============================================================================
// Helpers
// ============================================================================

/** A child's qualifiedName under `parent` — the one place the `parent>child`
 *  form is spelled; build lookups through it rather than by hand. */
export function qualify(parent: string | undefined, name: string): string {
  return parent ? `${parent}>${name}` : name;
}

function nameOf(node: Node): string {
  const named = node.childForFieldName('name');
  if (named) return named.text;
  // Fallback: scan children for an `identifier` / `type_identifier`.
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c && (c.type === 'identifier' || c.type === 'type_identifier' || c.type === 'property_identifier')) {
      return c.text;
    }
  }
  return '<anonymous>';
}

/** 0-based row of the declaration proper, past any leading `decorator`
 *  children and the comments interleaved with them. A bare TS
 *  `@sealed class Foo {}` keeps its decorators (and a comment written
 *  between `@sealed` and `class`) INSIDE the `class_declaration` node, so
 *  the node's own start is the `@sealed` line, not the `class` line a
 *  reader would cite. */
function declarationRow(node: Node): number {
  for (let i = 0; i < node.childCount; i++) {
    const c = node.child(i);
    if (c && c.type !== 'decorator' && c.type !== 'comment') return c.startPosition.row;
  }
  return node.startPosition.row;
}

function makeSymbol(
  node: Node,
  name: string,
  kind: SymbolKind,
  parentQname: string | undefined,
  children: ExtractedSymbol[] = [],
  params?: string[],
): ExtractedSymbol {
  return {
    qualifiedName: qualify(parentQname, name),
    name,
    kind,
    // tree-sitter rows are 0-based; we expose 1-based for UI alignment.
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    declLine: declarationRow(node) + 1,
    contentHash: hashText(normalizeForHash(node.text)),
    children,
    params,
  };
}

// ============================================================================
// Parameter extraction
// ============================================================================

/**
 * Reduce one parameter AST node to its bare name (or pattern, for
 * destructuring). Type annotations, default values, and TS modifiers
 * are stripped — we only want what the chip header should show.
 *
 * Cases:
 *   - `identifier`                          → name as-is
 *   - `rest_pattern`                        → `...rest` text as-is
 *   - `object_pattern` / `array_pattern`    → full pattern text (e.g. `{a, b}`)
 *   - TS `required_parameter` / `optional_parameter`
 *                                           → recurse into `pattern` field
 *                                             (drops type annotation)
 *   - JS `assignment_pattern` (`x = 5`)     → recurse into `left` field
 *                                             (drops default value)
 *   - Python `default_parameter` (`x=5`)    → `name` field
 *   - Python `typed_parameter` (`x: int`)   → first identifier child
 *   - Python `typed_default_parameter`      → `name` field
 *   - Python `list_splat_pattern` (`*args`) / `dictionary_splat_pattern` (`**kw`)
 *                                           → text as-is (preserves splat sigils)
 *   - anything else                         → text as-is (best-effort)
 */
function paramText(p: Node): string {
  switch (p.type) {
    case 'required_parameter':
    case 'optional_parameter': {
      // TypeScript: name binding lives in the `pattern` field; the
      // `type` field carries the annotation we want to drop.
      const pat = p.childForFieldName('pattern');
      return pat ? paramText(pat) : p.text;
    }
    case 'assignment_pattern': {
      // JS/TS: `(x = 5)` → strip the default expression.
      const left = p.childForFieldName('left');
      return left ? paramText(left) : p.text;
    }
    case 'default_parameter':
    case 'typed_default_parameter': {
      // Python: `x=5` / `x: int = 5` — drop both annotation and default.
      const name = p.childForFieldName('name');
      return name ? name.text : p.text;
    }
    case 'typed_parameter': {
      // Python: `x: int` — first identifier child is the name.
      for (let i = 0; i < p.namedChildCount; i++) {
        const c = p.namedChild(i);
        if (c?.type === 'identifier') return c.text;
      }
      return p.text;
    }
    // Identifiers, splat patterns, destructuring patterns — text as-is.
    default:
      return p.text;
  }
}

/**
 * Pull the parameter-name list off any callable AST node. Returns
 * `undefined` when there's no `parameters` field at all (filler
 * blocks, languages our extractor doesn't grok, weird AST shapes).
 * Returns `[]` for genuine zero-param callables — the UI uses this to
 * render `()` and distinguish "0 params" from "unknown".
 *
 * Handles two arrow-function shapes:
 *   - `(x, y) => …` — full `parameters` field with formal_parameters
 *   - `x => …`     — `parameter` field (singular) with a bare identifier
 */
function extractParams(fnNode: Node): string[] | undefined {
  // Single-parameter arrow shorthand: `x => …` has no formal_parameters
  // wrapper — tree-sitter exposes the bare identifier via the singular
  // `parameter` field.
  const single = fnNode.childForFieldName('parameter');
  if (single) return [single.text];

  const params = fnNode.childForFieldName('parameters');
  if (!params) return undefined;

  const out: string[] = [];
  for (let i = 0; i < params.namedChildCount; i++) {
    const p = params.namedChild(i);
    if (!p) continue;
    out.push(paramText(p));
  }
  return out;
}

// ============================================================================
// Per-kind extraction
// ============================================================================

/**
 * Extract methods from a class body. Class body is the `class_body` node.
 * We support `method_definition`, and `public_field_definition` whose value
 * is an arrow/function (the "() => {}" field method pattern).
 */
function extractClassMembers(body: Node | null, parentQname: string): ExtractedSymbol[] {
  if (!body) return [];
  const out: ExtractedSymbol[] = [];
  for (let i = 0; i < body.namedChildCount; i++) {
    const m = body.namedChild(i);
    if (!m) continue;
    if (m.type === 'method_definition') {
      out.push(withStatic(m,
        makeSymbol(m, nameOf(m), 'method', parentQname, [], extractParams(m)),
      ));
    } else if (m.type === 'public_field_definition') {
      const value = m.childForFieldName('value');
      if (value && (value.type === 'arrow_function' || value.type === 'function_expression')) {
        // Arrow-as-field methods carry params on the value node, not
        // the field-definition wrapper.
        out.push(withStatic(m,
          makeSymbol(m, nameOf(m), 'method', parentQname, [], extractParams(value)),
        ));
      }
    }
  }
  return out;
}

/** Marks a symbol made from a `static` class member. */
function withStatic(member: Node, symbol: ExtractedSymbol): ExtractedSymbol {
  return member.children.some(c => c?.type === 'static') ? { ...symbol, static: true } : symbol;
}

/** Recognize function-valued wrappers by their import binding, not just a
 * callee's spelling. An arbitrary factory accepting a callback can return data. */
function callableInitializer(value: Node | null, depth = 0): Node | null {
  if (!value || depth > 8) return null;
  if (value.type === 'arrow_function' || value.type === 'function_expression') return value;
  if (['parenthesized_expression', 'as_expression', 'satisfies_expression', 'non_null_expression'].includes(value.type)) {
    return callableInitializer(value.namedChild(0), depth + 1);
  }
  if (value.type !== 'call_expression') return null;
  const callee = value.childForFieldName('function');
  if (!callee) return null;
  const receiver = callee.type === 'member_expression' ? callee.childForFieldName('object') : null;
  const localName = receiver?.type === 'identifier' ? receiver.text : callee.type === 'identifier' ? callee.text : null;
  if (!localName) return null;
  let root = value;
  while (root.parent) root = root.parent;
  const binding = extractImportBindings(root).find(b => b.localName === localName);
  if (!binding) return null;
  const name = receiver ? callee.childForFieldName('property')?.text : binding.importedName;
  const namespace = binding.importedName === '*' || binding.importedName === 'default';
  if (receiver && !namespace) return null;
  const supported = binding.specifier === '@cockpit/effect-runtime/server'
    ? name === 'handler' || name === 'dynamicHandler'
    : binding.specifier === 'react' && ['memo', 'forwardRef', 'useCallback'].includes(name ?? '');
  if (!supported) return null;
  return callableInitializer(value.childForFieldName('arguments')?.namedChild(0) ?? null, depth + 1);
}

/**
 * Handle `const foo = () => {}` (function-valued) and `const x = expr`
 * (any other top-level variable declaration). Every declarator yields a
 * symbol — the Code Map's chip view treats every module-level binding
 * as its own architectural block, whether it's exported or not. The
 * `isExported` flag is preserved on the call site for future use but
 * no longer gates symbol emission.
 *
 * Non-function consts (`const VERSION = '1.0'`, `const router =
 * Router()`, `let counter = 0`, …) become their own blocks below the
 * imports block. Calls inside their initialisers attribute to them —
 * `const router = createRouter()` records a `router → createRouter`
 * edge.
 */
function extractFromLexical(
  decl: Node,
  parentQname: string | undefined,
  // Kept for symmetry with extractFromNode's signature; currently unused
  // but a future "public API only" filter could re-introduce gating.
  _isExported: boolean,
): ExtractedSymbol[] {
  const out: ExtractedSymbol[] = [];
  // `const a = f(), b = g()` declares two symbols: each takes its own
  // declarator's range, or every call in the statement would be attributed to
  // the first. A single declarator keeps the whole statement (keyword, export,
  // glued doc comment) as before. Known limit: ranges and call attribution are
  // by line, so declarators sharing ONE line still share their calls (all go to
  // the first); position-aware attribution would be an index-wide change.
  const declarators = decl.namedChildren.filter((c): c is Node => c?.type === 'variable_declarator');
  const rangeOf = (declarator: Node) => (declarators.length > 1 ? declarator : decl);
  for (let i = 0; i < decl.namedChildCount; i++) {
    const declarator = decl.namedChild(i);
    if (!declarator || declarator.type !== 'variable_declarator') continue;
    const nameNode = declarator.childForFieldName('name');
    const valueNode = declarator.childForFieldName('value');
    if (!nameNode) continue;

    const name = nameNode.text;
    const functionValue = callableInitializer(valueNode);
    const isFn = functionValue !== null;

    // Take params from the actual callback, including wrapped initializers.
    // Each declarator has its own callback and parameter list.
    const params = functionValue ? extractParams(functionValue) : undefined;
    const symbol = makeSymbol(
      rangeOf(declarator),
      name,
      isFn ? 'function' : 'const',
      parentQname,
      [],
      params,
    );
    if (nameNode.type === 'object_pattern' || nameNode.type === 'array_pattern') {
      symbol.boundNames = patternBindingNames(nameNode);
    }
    out.push(symbol);

    // Tier 2: object-literal property-method flattening.
    //
    // Pattern: `const api = { fetchUser: () => {...}, save: function () {...} }`
    // We emit a method symbol per function-valued property under qname
    // `<parent.>api>fetchUser`. The chip view doesn't render `>` symbols
    // as their own blocks (they roll up to the parent for display) —
    // these symbols exist for the call resolver only, so a callsite
    // `api.fetchUser()` can find a real definition rather than dying as
    // an unresolvable METHOD pin.
    //
    // Shorthand methods (`{ foo() {} }`) and arrow / function-expression
    // pair values (`{ foo: () => {} }`) are both handled. Computed keys
    // and spread elements are skipped — they have no stable name.
    if (valueNode && valueNode.type === 'object' && !isFn) {
      const childParent = parentQname ? `${parentQname}>${name}` : name;
      for (let j = 0; j < valueNode.namedChildCount; j++) {
        const prop = valueNode.namedChild(j);
        if (!prop) continue;
        if (prop.type === 'pair') {
          const keyNode = prop.childForFieldName('key');
          const valNode = prop.childForFieldName('value');
          if (!keyNode || !valNode) continue;
          if (
            keyNode.type !== 'property_identifier' &&
            keyNode.type !== 'identifier'
          ) {
            continue;
          }
          if (
            valNode.type !== 'arrow_function' &&
            valNode.type !== 'function_expression'
          ) {
            continue;
          }
          out.push(
            makeSymbol(
              prop,
              keyNode.text,
              'method',
              childParent,
              [],
              extractParams(valNode),
            ),
          );
        } else if (prop.type === 'method_definition') {
          // `{ foo() {} }` shorthand
          const propName = nameOf(prop);
          if (propName) {
            out.push(
              makeSymbol(prop, propName, 'method', childParent, [], extractParams(prop)),
            );
          }
        }
      }
    }
  }
  return out;
}

// ============================================================================
// Top-level dispatcher
// ============================================================================

/**
 * Extract symbols from one node. Dispatches on node.type.
 * `parentQname` is undefined for top-level. `isExported` is true if the
 * caller is an export_statement unwrapping its inner declaration.
 */
function extractFromNode(
  node: Node,
  parentQname: string | undefined,
  isExported = false,
): ExtractedSymbol[] {
  switch (node.type) {
    case 'export_statement':
    case 'export_default_declaration': {
      // Unwrap. The inner declaration is the first named child in practice.
      const out: ExtractedSymbol[] = [];
      for (let i = 0; i < node.namedChildCount; i++) {
        const inner = node.namedChild(i);
        if (inner) out.push(...extractFromNode(inner, parentQname, true));
      }
      return out;
    }

    case 'function_declaration':
    case 'generator_function_declaration': {
      return [
        makeSymbol(node, nameOf(node), 'function', parentQname, [], extractParams(node)),
      ];
    }

    case 'class_declaration':
    case 'abstract_class_declaration': {
      const className = nameOf(node);
      const qname = qualify(parentQname, className);
      const body = node.childForFieldName('body');
      const members = extractClassMembers(body, qname);
      return [makeSymbol(node, className, 'class', parentQname, members)];
    }

    case 'interface_declaration': {
      return [makeSymbol(node, nameOf(node), 'interface', parentQname)];
    }

    case 'type_alias_declaration': {
      return [makeSymbol(node, nameOf(node), 'type', parentQname)];
    }

    case 'enum_declaration': {
      return [makeSymbol(node, nameOf(node), 'enum', parentQname)];
    }

    case 'lexical_declaration':
    case 'variable_declaration': {
      return extractFromLexical(node, parentQname, isExported);
    }

    // ---- Python ------------------------------------------------------------
    case 'function_definition': {
      // `def foo(): ...`. parentQname is undefined at module level; for
      // class members we recurse from `extractClassMembers`-equivalent
      // (nested calls below).
      return [
        makeSymbol(node, nameOf(node), 'function', parentQname, [], extractParams(node)),
      ];
    }

    case 'class_definition': {
      const className = nameOf(node);
      const qname = qualify(parentQname, className);
      const body = node.childForFieldName('body');
      const members = extractPythonClassMembers(body, qname);
      return [makeSymbol(node, className, 'class', parentQname, members)];
    }

    case 'decorated_definition': {
      // `@decorator\ndef foo(): ...` or `@decorator\nclass Foo: ...`.
      // The inner `definition` field carries the actual function/class
      // node; we extract from that but use the OUTER node's line range
      // (so the block visually includes the decorator lines).
      const inner = node.childForFieldName('definition');
      if (!inner) return [];
      const innerSymbols = extractFromNode(inner, parentQname, false);
      // Re-project line range to span the decorator(s) too. We only ever
      // produce a single symbol here, but iterate for safety.
      return innerSymbols.map((s) => ({
        ...s,
        // `declLine` stays on the inner `def` / `class` line.
        startLine: node.startPosition.row + 1,
        // Re-hash from the decorated text so contentHash captures the
        // decorator change too. The simplest form: hash the outer node.
        contentHash: hashText(normalizeForHash(node.text)),
      }));
    }

    case 'expression_statement': {
      // Two roles for `expression_statement`:
      //   (1) JS/TS: labelled call statements with anonymous function
      //       arguments (route handlers, event listeners). Handled by
      //       `extractFromCallStatement`.
      //   (2) Python: top-level assignments live INSIDE expression_statement
      //       wrappers (`expression_statement → assignment`). We surface the
      //       assigned name as a `const` block, mirroring TS `const` extraction.
      const out: ExtractedSymbol[] = [];
      for (let i = 0; i < node.namedChildCount; i++) {
        const c = node.namedChild(i);
        if (c?.type === 'assignment') {
          const sym = extractPythonAssignment(node, c, parentQname);
          if (sym) out.push(sym);
        }
      }
      // Fall back to the JS/TS handler so `router.post("/x", () => {})`
      // still produces a route-handler symbol on .ts files.
      out.push(...extractFromCallStatement(node, parentQname));
      return out;
    }

    default:
      return [];
  }
}

/**
 * Extract anonymous-function arguments from a top-level call expression.
 *
 * Triggers on patterns like:
 *   - `router.post("/path", async (req, res) => { … })`
 *   - `app.get("/path", handler, (req, res) => { … })`
 *   - `el.addEventListener("click", e => { … })`
 *   - `bus.on("event:name", () => { … })`
 *
 * We require a string-literal first argument to act as the symbol's name —
 * without it the call could be `arr.map(x => x.foo)` / `Promise.then(...)`
 * etc. and we'd flood the symbol list with low-value anonymous nodes. The
 * string label gives the handler a meaningful name (`post /send-by-email`,
 * `addEventListener click`) that's stable across reads.
 *
 * Multiple function arguments to the same call (rare but possible — middleware
 * arrays inline) are emitted as separate symbols suffixed `#1`, `#2`, … so
 * qualifiedNames stay unique within the file.
 */
function extractFromCallStatement(
  node: Node,
  parentQname: string | undefined,
): ExtractedSymbol[] {
  // expression_statement → [await_expression →]? call_expression
  let call: Node | null = null;
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (!c) continue;
    if (c.type === 'call_expression') {
      call = c;
      break;
    }
    if (c.type === 'await_expression') {
      for (let j = 0; j < c.namedChildCount; j++) {
        const inner = c.namedChild(j);
        if (inner?.type === 'call_expression') {
          call = inner;
          break;
        }
      }
      break;
    }
  }
  if (!call) return [];

  const callee = call.childForFieldName('function');
  const args = call.childForFieldName('arguments');
  if (!callee || !args) return [];

  let label: string | null = null;
  const fnArgs: Node[] = [];
  for (let i = 0; i < args.namedChildCount; i++) {
    const arg = args.namedChild(i);
    if (!arg) continue;
    if (label === null && (arg.type === 'string' || arg.type === 'template_string')) {
      const t = arg.text;
      // Strip surrounding quotes/backticks if present.
      label = t.length >= 2 && /^["'`]/.test(t) ? t.slice(1, -1) : t;
    }
    if (arg.type === 'arrow_function' || arg.type === 'function_expression') {
      fnArgs.push(arg);
    }
  }

  // Skip when there's no labelling string — too noisy otherwise.
  if (fnArgs.length === 0 || !label) return [];

  const calleeName = leafCalleeName(callee);
  const baseName = calleeName ? `${calleeName} ${label}` : label;
  return fnArgs.map((fnArg, i) =>
    makeSymbol(
      fnArg,
      fnArgs.length > 1 ? `${baseName} #${i + 1}` : baseName,
      'function',
      parentQname,
      [],
      extractParams(fnArg),
    ),
  );
}

/**
 * Extract methods (and nested classes) from a Python `class_definition`'s
 * body. The body is a `block` node whose children are statements: each
 * `function_definition` / `decorated_definition` becomes a method symbol.
 * Plain `expression_statement` (e.g. class-level docstrings or attribute
 * assignments) is skipped — we want callable members only, mirroring how
 * `extractClassMembers` handles TS classes.
 */
function extractPythonClassMembers(body: Node | null, parentQname: string): ExtractedSymbol[] {
  if (!body) return [];
  const out: ExtractedSymbol[] = [];
  for (let i = 0; i < body.namedChildCount; i++) {
    const m = body.namedChild(i);
    if (!m) continue;
    if (m.type === 'function_definition') {
      out.push(
        makeSymbol(m, nameOf(m), 'method', parentQname, [], extractParams(m)),
      );
    } else if (m.type === 'decorated_definition') {
      const inner = m.childForFieldName('definition');
      if (inner?.type === 'function_definition') {
        // Use outer (decorated) range for line span; standard makeSymbol
        // hashing then captures any decorator change. Params come off
        // the inner function node — decorators don't reshape them.
        out.push({
          ...makeSymbol(inner, nameOf(inner), 'method', parentQname, [], extractParams(inner)),
          startLine: m.startPosition.row + 1,
          contentHash: hashText(normalizeForHash(m.text)),
        });
      } else if (inner?.type === 'class_definition') {
        // Nested class — extract recursively. Use a synthetic class
        // member entry for symmetry with class_definition handling.
        const innerName = nameOf(inner);
        const innerQname = qualify(parentQname, innerName);
        const innerBody = inner.childForFieldName('body');
        const nested = extractPythonClassMembers(innerBody, innerQname);
        out.push({
          ...makeSymbol(inner, innerName, 'class', parentQname, nested),
          startLine: m.startPosition.row + 1,
          contentHash: hashText(normalizeForHash(m.text)),
        });
      }
    } else if (m.type === 'class_definition') {
      // Inner class without decorator.
      const innerName = nameOf(m);
      const innerQname = qualify(parentQname, innerName);
      const innerBody = m.childForFieldName('body');
      const nested = extractPythonClassMembers(innerBody, innerQname);
      out.push(makeSymbol(m, innerName, 'class', parentQname, nested));
    }
  }
  return out;
}

/**
 * Surface a top-level Python assignment as a `const` block.
 *
 * Python assignments live inside `expression_statement` wrappers:
 *   `expression_statement → assignment`. We only handle the trivial
 *   `IDENTIFIER = expr` form — `tuple_pattern`, `attribute`, `subscript`
 *   left-hand sides aren't name bindings in our sense, so they fall
 *   through to filler-block coverage.
 *
 * The block range is taken from the OUTER `expression_statement` so the
 * trailing newline / semicolon (rare in Python) is included.
 */
function extractPythonAssignment(
  outer: Node,
  assignment: Node,
  parentQname: string | undefined,
): ExtractedSymbol | null {
  const lhs = assignment.childForFieldName('left');
  if (!lhs || lhs.type !== 'identifier') return null;
  const name = lhs.text;
  return {
    qualifiedName: qualify(parentQname, name),
    name,
    kind: 'const',
    startLine: outer.startPosition.row + 1,
    endLine: outer.endPosition.row + 1,
    declLine: outer.startPosition.row + 1,
    contentHash: hashText(normalizeForHash(outer.text)),
    children: [],
  };
}

/** The "rightmost" identifier in a call-expression callee. For `foo()` it's
 *  `foo`; for `router.post()` it's `post`; for chained calls we keep walking
 *  inward. Returns empty string if we can't find a usable name. */
function leafCalleeName(node: Node): string {
  if (node.type === 'identifier') return node.text;
  if (node.type === 'member_expression') {
    const prop = node.childForFieldName('property');
    return prop?.text ?? '';
  }
  if (node.type === 'call_expression') {
    const fn = node.childForFieldName('function');
    return fn ? leafCalleeName(fn) : '';
  }
  return '';
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Synthesise a block representing the file's import / re-export header.
 *
 * The Code Map's chip view shows top-level symbols as code blocks; the
 * import section at the top of a file isn't a "symbol" in any normal
 * sense, but it IS architecturally important (the file's external
 * surface area), so we emit a synthetic ExtractedSymbol covering it.
 *
 * Boundary detection: scan top-level statements in source order; collect
 * contiguous `import_statement` nodes plus `export_statement` nodes that
 * have a `source` field (those are re-exports — `export { x } from
 * './y'` / `export * from '../../server/codeMap/y'`). Stop at the first non-header statement.
 *
 * Range: from the FIRST header statement's start line to the LAST one's
 * end line. Anything before the first import (file-level docstrings,
 * `'use client'` directives) lands in a filler block instead — that
 * keeps the imports block from overlapping random pre-import code.
 */
// ============================================================================
// Lean 4
// ============================================================================

/**
 * Lean declaration node type → SymbolKind.
 *
 * The grammar folds keyword pairs into one node, so this table is shorter than
 * the Lean keyword list: `theorem` also matches `lemma`, and `structure` also
 * matches `class`.
 *
 * The mapping is lossy — `theorem` and `def` both land on `'function'` —
 * because `SymbolKind` is a closed union wired into `FUNCTION_LIKE_KINDS`, the
 * chip layout and the analytics passes. Adding a `'theorem'` kind would ripple
 * through all of them to serve a language that never enters the call graph
 * (Lean has no `LanguageHandler`; see `serverTreeSitter.ts`). The declaration
 * keyword stays visible in the source line the block renders, so nothing a
 * reviewer needs is actually lost.
 */
const LEAN_DECL_KINDS: Readonly<Record<string, SymbolKind>> = {
  theorem: 'function', // also `lemma`
  def: 'function',
  abbrev: 'function',
  example: 'function',
  instance: 'const',
  structure: 'class', // also `class`
  inductive: 'type',
  axiom: 'const',
  opaque: 'const',
  constant: 'const',
};

/**
 * Last line of a node that actually holds content, 1-based.
 *
 * Lean tactic blocks (`:= by` + an indented block) are whitespace-delimited, so
 * tree-sitter ends them at the START of the next token — the node's
 * `endPosition` sits on the following declaration's first line. Taking that row
 * verbatim makes ADJACENT DECLARATIONS OVERLAP, e.g. `a` = L1-3 and `b` = L3-3,
 * and a line owned by two blocks corrupts the block-diff projection.
 *
 * Measured: only `by` blocks over-extend; a term-mode `:= trivial` one-liner
 * ends exactly on its own line. Clamping by the trailing-whitespace newline
 * count fixes the former and is a no-op for the latter.
 *
 * `contentHash` needs no equivalent guard — `normalizeForHash` already collapses
 * and trims whitespace.
 */
function contentEndLine(node: Node): number {
  const rawEnd = node.endPosition.row + 1;
  const trimmed = node.text.replace(/\s+$/, '');
  const dropped = node.text.slice(trimmed.length);
  if (!dropped) return rawEnd;
  const newlines = dropped.split('\n').length - 1;
  // Never collapse past the node's own first line.
  return Math.max(node.startPosition.row + 1, rawEnd - newlines);
}

/**
 * Walk Lean's top level, tracking the namespace stack.
 *
 * `namespace` / `section` / `end` are FLAT SIBLINGS in this grammar, not
 * nesting nodes — upstream made that call because Lean and Mathlib files
 * routinely leave namespaces unclosed and rely on EOF. So the enclosing
 * namespace of a declaration is not reachable from the declaration node; it
 * has to be reconstructed by pairing siblings, which is what this does.
 *
 * `namespace Foo.Bar` is a single push (one node, dotted name), so `end
 * Foo.Bar` is a single pop — the pairing stays 1:1 and we can pop blindly
 * without matching names. A stray `end` just pops whatever is open; an
 * unclosed namespace simply stays on the stack until EOF. Both are
 * best-effort by design: this is a naming aid, not a scope checker.
 *
 * Unparsed regions arrive as `ERROR` siblings and are skipped here, then
 * picked up by `computeFillerBlocks` as anonymous `__code_*__` blocks — i.e.
 * they degrade to the line-level diff that `.lean` files got before this
 * grammar existed.
 */
function extractLeanTopLevel(rootNode: Node): ExtractedSymbol[] {
  const out: ExtractedSymbol[] = [];
  /** Open scopes; `null` = a `section`, which opens a scope but adds no name. */
  const nsStack: (string | null)[] = [];

  for (let i = 0; i < rootNode.namedChildCount; i++) {
    const child = rootNode.namedChild(i);
    if (!child) continue;

    switch (child.type) {
      case 'namespace':
        nsStack.push(child.childForFieldName('name')?.text ?? null);
        continue;
      case 'section':
        nsStack.push(null);
        continue;
      case 'end':
        nsStack.pop();
        continue;
      default:
        break;
    }

    // A declaration is either the `declaration` wrapper (which also carries
    // attributes and modifiers, so it — not the inner node — is the right
    // span and hash boundary) or, defensively, a bare declaration node.
    let inner: Node | null = null;
    if (child.type === 'declaration') {
      for (let j = 0; j < child.namedChildCount; j++) {
        const c = child.namedChild(j);
        if (c && c.type in LEAN_DECL_KINDS) {
          inner = c;
          break;
        }
      }
    } else if (child.type in LEAN_DECL_KINDS) {
      inner = child;
    }
    if (!inner) continue;

    // `example` and anonymous `instance` have no `name` field at all — the
    // grammar models them as genuinely nameless. Fall back to the keyword and
    // let `dedupeQualifiedNames` suffix the collisions, rather than emitting
    // null-named symbols the diff cannot key on.
    const declared = inner.childForFieldName('name')?.text ?? inner.type;
    const prefix = nsStack.filter((s): s is string => s !== null);

    out.push({
      // Dot-joined, not `>`-joined: this IS the Lean name, so a reviewer can
      // paste it straight into `#check`. Nothing parses `qualifiedName` on
      // `>` outside the project-graph analytics, which Lean never enters.
      qualifiedName: [...prefix, declared].join('.'),
      name: declared,
      kind: LEAN_DECL_KINDS[inner.type],
      startLine: child.startPosition.row + 1,
      endLine: contentEndLine(child),
      // The `theorem` / `def` keyword line, past any `@[simp]` attributes
      // the wrapper's range starts on.
      declLine: inner.startPosition.row + 1,
      contentHash: hashText(normalizeForHash(child.text)),
      children: [],
    });
  }
  return out;
}

function extractImportHeader(rootNode: Node): ExtractedSymbol | null {
  const headerNodes: Node[] = [];
  let firstLine = -1;
  let lastLine = -1;
  for (let i = 0; i < rootNode.namedChildCount; i++) {
    const c = rootNode.namedChild(i);
    if (!c) continue;
    const isHeader =
      // JS/TS: `import X from 'y'`, `import 'y'`
      c.type === 'import_statement' ||
      // JS/TS: `export { x } from '../../server/codeMap/y'` (re-export with `source` field)
      (c.type === 'export_statement' && c.childForFieldName('source') !== null) ||
      // Python: `from x import y` / `from .x import y`
      c.type === 'import_from_statement' ||
      // Python: `import x` / `import x.y as z`
      c.type === 'future_import_statement' ||
      // Lean 4: `import Mathlib`, `public import X`, `import all X`.
      // Bare `import` (not `_statement`) is Lean's node name; no other
      // bundled grammar uses it, so this needs no language guard.
      c.type === 'import';
    if (isHeader) {
      headerNodes.push(c);
      if (firstLine < 0) firstLine = c.startPosition.row + 1;
      lastLine = c.endPosition.row + 1;
    } else if (firstLine >= 0) {
      // We've entered the header block; the first non-header statement
      // closes it. Anything afterwards is regular extraction territory.
      break;
    }
    // Pre-header non-imports (directives, leading comments, etc.) are
    // skipped here and picked up by the filler-block pass.
  }
  if (firstLine < 0) return null;
  // Hash the concatenated text of header statements so before/after
  // snapshots register a real change when imports rotate.
  const text = headerNodes.map((n) => n.text).join('\n');
  return {
    qualifiedName: '__imports__',
    name: 'imports',
    kind: 'unknown',
    startLine: firstLine,
    endLine: lastLine,
    declLine: firstLine,
    contentHash: hashText(normalizeForHash(text)),
    children: [],
  };
}

/** Nodes that document or annotate the item BELOW them: comments
 * (`comment` in TS/JS/Go/Python/Lean, Rust's `line_comment` /
 * `block_comment`) and Rust outer attributes. Rust inner doc comments and
 * inner attributes are excluded — they belong to the enclosing module. */
function isLeadingTrivia(node: Node): boolean {
  if (node.type === 'attribute_item') return true;
  if (!node.type.endsWith('comment')) return false;
  for (let i = 0; i < node.namedChildCount; i++) {
    if (node.namedChild(i)?.type === 'inner_doc_comment_marker') return false;
  }
  return true;
}

/**
 * Extend each top-level symbol's `startLine` upward over the doc comment
 * block — and the decorators / attributes — glued to it, so they render
 * inside the symbol's card instead of becoming their own `code` filler
 * block.
 *
 * Why this exists: every extractor derives a symbol's range from its
 * DECLARATION node, and tree-sitter keeps leading comments as separate
 * root-level siblings. So `/** … *\/` above `export const Foo` was left
 * uncovered and `computeFillerBlocks` scooped it up — the chip view
 * showed a nameless `code · 5 lines` card followed by the symbol it
 * documents, splitting one unit of reading across two cards. The same
 * split happens for:
 *   - Rust outer attributes (`#[derive(Debug)]`): root-level
 *     `attribute_item` siblings that usually sit BETWEEN the `///` doc
 *     comment and the item, so they also have to be part of the chain or
 *     the doc comment above them is cut off too.
 *   - TS `@Component(...) export class Foo`: the decorators hang off the
 *     `export_statement` wrapper while the symbol is ranged from the inner
 *     `class_declaration`.
 *
 * NOT absorbed: Rust inner doc comments (`//!`, `/*! *\/`) and inner
 * attributes (`#![allow(...)]`). Both describe the enclosing module, not
 * the item that happens to follow them.
 *
 * Adjacency rule: absorb ONLY a run of such nodes that touches the
 * symbol with no blank line anywhere in the chain (`node.endLine ===
 * start - 1`, repeatedly). A comment separated by a blank line is a
 * section marker about the region, not documentation of the next symbol,
 * and stays its own filler block. The walk also stops at any line
 * already covered by another symbol, so two adjacent symbols can never
 * claim the same comment.
 *
 * `contentHash` is deliberately NOT recomputed over the widened range:
 * it is the pairing/"modified" key for symbol history
 * (`blockDiffProjection`, FunctionHistoryDrawer), and re-hashing here
 * would flip the hash of every documented symbol in every project at
 * once — a wave of "changes" that never happened, with no index-version
 * field to hang an invalidation off. Range is a view concern; the hash
 * keeps meaning "the code changed".
 *
 * `declLine` is left untouched: consumers that cite a symbol's position
 * (the /cg endpoints, search hits) must point at the declaration, not at
 * the first line of its JSDoc.
 *
 * Mutates in place, and is idempotent: after the first pass the absorbed
 * lines are inside the symbol, so the `endLine === start - 1` probe
 * finds the node again but its lines now lie within the symbol itself —
 * guarded by the covered check below.
 */
export function absorbLeadingComments(
  rootNode: Node,
  symbols: readonly ExtractedSymbol[],
): void {
  // Decorated TS exports first: pull the symbol up to its wrapper so the
  // decorators are inside it, and the comment walk below then continues
  // from the wrapper's first line.
  for (let i = 0; i < rootNode.namedChildCount; i++) {
    const c = rootNode.namedChild(i);
    if (c?.type !== 'export_statement') continue;
    const decl = c.childForFieldName('declaration');
    if (!decl || decl.startPosition.row === c.startPosition.row) continue;
    const declStart = decl.startPosition.row + 1;
    for (const s of symbols) {
      if (s.kind !== 'unknown' && s.startLine === declStart) s.startLine = c.startPosition.row + 1;
    }
  }

  // Root-level leading nodes, indexed by the line they END on — that is
  // the only lookup direction the upward walk needs.
  const commentByEndLine = new Map<number, Node>();
  for (let i = 0; i < rootNode.namedChildCount; i++) {
    const c = rootNode.namedChild(i);
    if (!c || !isLeadingTrivia(c)) continue;
    // tree-sitter-rust's `///` doc comments own their trailing newline,
    // so they end at column 0 of the NEXT row — the very line the
    // documented item starts on. Count that as ending on the row above,
    // or the adjacency probe below never matches a Rust doc comment.
    const endRow = c.endPosition.column === 0 && c.endPosition.row > c.startPosition.row
      ? c.endPosition.row - 1
      : c.endPosition.row;
    commentByEndLine.set(endRow + 1, c);
  }
  if (commentByEndLine.size === 0) return;

  // Lines owned by some symbol — the barrier that stops one symbol from
  // eating a comment that already sits inside its predecessor's range.
  const covered = new Set<number>();
  for (const s of symbols) {
    for (let i = s.startLine; i <= s.endLine; i++) covered.add(i);
  }

  for (const s of symbols) {
    // Synthetics (`__imports__`) have no documentation relationship with
    // the lines above them; leave their ranges exactly as computed.
    if (s.kind === 'unknown') continue;
    let start = s.startLine;
    for (;;) {
      const c = commentByEndLine.get(start - 1);
      if (!c) break;
      const cStart = c.startPosition.row + 1;
      let blocked = false;
      for (let i = cStart; i <= start - 1; i++) {
        if (covered.has(i)) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
      start = cStart;
    }
    if (start === s.startLine) continue;
    for (let i = start; i < s.startLine; i++) covered.add(i);
    // Only the range moves: `declLine` was fixed by the extractor (for a
    // decorated Python definition it already sits on the `def`).
    s.startLine = start;
  }
}

/**
 * Synthesise "filler" blocks covering any module-level lines NOT already
 * captured by an extracted symbol or by the imports block.
 *
 * Why: the chip view promises 1:1 visibility with what an editor would
 * show — every line of code lands in exactly one block. Top-level
 * expression statements (Express middleware setup, `dotenv.config()`,
 * `app.listen(3000)`, `if (DEV) { … }`), pre-import docstrings, and
 * trailing module code don't fit into any AST-extractor's "symbol"
 * shape, so they'd otherwise vanish from the chip. Filler blocks scoop
 * them up.
 *
 * Algorithm:
 *   1. Mark every line in [1, fileLineCount] as covered iff at least
 *      one extracted symbol (incl. the imports block) spans it.
 *   2. Walk the file in line order; each contiguous run of UNCOVERED
 *      lines becomes a candidate filler block.
 *   3. Skip pure-whitespace runs (blank gaps between functions don't
 *      need their own empty block).
 *   4. Emit each remaining run as a synthetic symbol with kind=`unknown`,
 *      name=`code`, and a content hash from the actual source text so
 *      the symbol-diff feature still detects changes.
 */
export function computeFillerBlocks(
  rootNode: Node,
  existing: readonly ExtractedSymbol[],
): ExtractedSymbol[] {
  const source = rootNode.text;
  const lines = source.split('\n');
  const fileLineCount = lines.length;
  if (fileLineCount === 0) return [];

  // 1-based covered map. +1 for sentinel safety.
  const covered = new Uint8Array(fileLineCount + 2);
  for (const s of existing) {
    const lo = Math.max(1, s.startLine);
    const hi = Math.min(fileLineCount, s.endLine);
    for (let i = lo; i <= hi; i++) covered[i] = 1;
  }

  const fillers: ExtractedSymbol[] = [];
  const flush = (start: number, end: number) => {
    // Skip ranges that contain only blank / whitespace lines — they're
    // implicit visual gaps between blocks, not content.
    let hasContent = false;
    for (let i = start; i <= end; i++) {
      const ln = lines[i - 1];
      if (ln && ln.trim().length > 0) {
        hasContent = true;
        break;
      }
    }
    if (!hasContent) return;
    const text = lines.slice(start - 1, end).join('\n');
    fillers.push({
      qualifiedName: `__code_${start}_${end}__`,
      name: 'code',
      kind: 'unknown',
      startLine: start,
      endLine: end,
      declLine: start,
      contentHash: hashText(normalizeForHash(text)),
      children: [],
    });
  };

  let runStart = -1;
  for (let i = 1; i <= fileLineCount; i++) {
    if (!covered[i]) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      flush(runStart, i - 1);
      runStart = -1;
    }
  }
  if (runStart >= 0) flush(runStart, fileLineCount);
  return fillers;
}

/**
 * Walk the tree's root and return top-level symbols.
 * Designed to be called once per (file, snapshot) — caller pairs results from
 * before/after snapshots and pairs them by qualifiedName for diffing.
 *
 * Three layers contribute symbols:
 *   1. The synthetic "imports" block (if any imports / re-exports exist).
 *   2. Regular AST extraction (functions, classes, types, consts, …).
 *   3. Filler blocks for any lines not yet covered — the chip view
 *      mirrors the file 1:1 so nothing disappears.
 *
 * Output isn't sorted: callers (`fileFunctionsFromIndex`) sort by
 * startLine for the chip render.
 */
export function extractSymbolsFromTree(
  rootNode: Node,
  grammar?: GrammarId,
): ExtractedSymbol[] {
  const out: ExtractedSymbol[] = [];
  const header = extractImportHeader(rootNode);
  if (header) out.push(header);
  if (grammar === 'lean') {
    // Lean needs SIBLING state (the namespace/section/end stack), which
    // `extractFromNode`'s one-node-at-a-time contract cannot carry. Kept as a
    // separate walker rather than bolted into that switch so the TS/JS/Python
    // paths are provably untouched. Everything after this branch — comment
    // absorption, filler blocks, dedupe — is language-agnostic and shared.
    out.push(...extractLeanTopLevel(rootNode));
  } else {
    for (let i = 0; i < rootNode.namedChildCount; i++) {
      const child = rootNode.namedChild(i);
      if (child) out.push(...extractFromNode(child, undefined, false));
    }
  }
  absorbLeadingComments(rootNode, out);
  out.push(...computeFillerBlocks(rootNode, out));

  dedupeQualifiedNames(out);
  return out;
}

/**
 * Enforce the file-local uniqueness invariant this module documents but never
 * guarded (see `extractFromCallStatement`'s `#1` / `#2` convention, extended
 * here to collisions ACROSS statements). Mutates in place, source order, and
 * is idempotent — a second pass over already-suffixed names is a no-op.
 *
 * Real collisions, one per language:
 *   - TS   two `it("same label", …)` in one test file; a `get foo` / `set foo`
 *          accessor pair (`A>foo`); declaration merging (`const X` + `type X`)
 *   - Go   several `func init()` in one file (legal); repeated `var _ = …`
 *          compile-time interface assertions
 *   - Rust `impl Display for Foo` + `impl Debug for Foo` — impl members are
 *          qualified by target type only, so both land on `Foo>fmt`
 *
 * Everything downstream keys on qualifiedName and silently collapses on a
 * duplicate: `symbolsByQname` (last wins), the intra-edge dedup key, `diffBlocks`' before/after maps, and the
 * chip rows' React keys. Suffixing the later occurrence cannot make any of
 * those worse than the collapse they do today.
 *
 * Recurses into `children` — nested members share the file's namespace
 * (`A>foo` is as much a lookup key as `A` is).
 */
export function dedupeQualifiedNames(syms: ExtractedSymbol[]): void {
  const seen = new Map<string, number>();
  const walk = (arr: ExtractedSymbol[]) => {
    for (const s of arr) {
      const n = (seen.get(s.qualifiedName) ?? 0) + 1;
      seen.set(s.qualifiedName, n);
      if (n > 1) s.qualifiedName = `${s.qualifiedName}#${n}`;
      walk(s.children);
    }
  };
  walk(syms);
}
