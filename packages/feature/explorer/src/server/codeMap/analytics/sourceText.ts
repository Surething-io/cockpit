/**
 * Source text helpers for the maps' pattern tables — syntax only, no index.
 *
 * `staticString` evaluates a route path argument when syntax settles it: string
 * literals and module-level string constants of the same file joined by `+`.
 */

/** Index just past the string starting at `start`; a quote other than a
 *  backtick that meets a newline ends there (unterminated). */
function skipString(text: string, start: number): number {
  const q = text[start];
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (c === q) return i + 1;
    if (c === '\n' && q !== '`') return i;
    i++;
  }
  return i;
}

/** The test every proven constant passes: its definition is the module-level
 *  declaration the parse tree recorded (`decls`: name → line), so a look-alike
 *  inside a string is none.
 *
 *  Linear in the text for any number of constants: one line table, one
 *  identifier scan. Per-constant rescans of the text held the main thread for
 *  700 ms+ on a file with 8,000 constants. */
function declaredIn(text: string, decls: ReadonlyMap<string, number>): (name: string, offset: number) => boolean {
  const lineOf = lineIndex(text);
  return (name, offset) => decls.get(name) === lineOf(offset);
}

/** JS/TS string constants (the TS-family handlers' `moduleStringConstants`):
 *  a module-level (column 0) `const NAME = "…"` the index recorded — the
 *  language forbids rebinding it, so no other occurrence matters. A name
 *  declared twice proves nothing. `text` is comment-free. */
export function jsStringConstants(text: string, decls: ReadonlyMap<string, number>): Map<string, string> {
  const out = new Map<string, string>();
  const declared = declaredIn(text, decls);
  const re = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w.[\]| ]+)?=\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2\s*;?\s*$/gm;
  const seen = new Map<string, number>();
  for (const m of text.matchAll(re)) {
    if (!declared(m[1], m.index!)) continue;
    seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
    out.set(m[1], m[3]);
  }
  for (const [name, n] of seen) if (n > 1) out.delete(name);
  return out;
}

/** Python string constants (the Python handler's `moduleStringConstants`): a
 *  module-level `NAME = "…"` the index recorded whose every other occurrence in
 *  the file lies inside a decorator's argument list (and is not a `:=` target).
 *  Any other use — a read, or a binding of any form — leaves the value unknown,
 *  so no binding form needs listing. A file with a star import
 *  (`from m import *`, which may bind any name without spelling it) proves
 *  none. `text` is comment-free. */
export function pythonStringConstants(text: string, decls: ReadonlyMap<string, number>): Map<string, string> {
  const out = new Map<string, string>();
  if (/^[ \t]*from\s+\S+\s+import\s+\*/m.test(text)) return out;
  const declared = declaredIn(text, decls);
  const re = /^([A-Za-z_]\w*)\s*(?::\s*[\w.[\]| ]+)?=\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2\s*$/gm;
  const inDecorator = regionIndex(decoratorArgRegions(text));
  const candidates = [...text.matchAll(re)].filter(m => declared(m[1], m.index!));
  if (!candidates.length) return out;
  // Every occurrence of a candidate name: an identifier not preceded by a word
  // character or `.` (a maximal match, so not followed by a word character).
  const wanted = new Set(candidates.map(m => m[1]));
  const uses = new Map<string, number[]>();
  for (const u of text.matchAll(/(?<![\w.])[A-Za-z_]\w*/g)) {
    if (!wanted.has(u[0])) continue;
    let at = uses.get(u[0]);
    if (!at) uses.set(u[0], at = []);
    at.push(u.index!);
  }
  const walrus = /\s*:=/y;
  const isWalrusTarget = (end: number) => { walrus.lastIndex = end; return walrus.test(text); };
  for (const m of candidates) {
    const name = m[1];
    const definition = m.index!;
    const proven = (uses.get(name) ?? []).every((at) => at === definition
      || (inDecorator(at) && !isWalrusTarget(at + name.length)));
    if (proven) out.set(name, m[3]);
  }
  return out;
}

/** 1-based line of an offset, by binary search over precomputed line starts. */
function lineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Whether an offset lies in any [start, end) region, by binary search. Regions
 *  come in start order and may nest, so a running maximum of `end` answers
 *  "does any region starting at or before this offset still cover it". */
function regionIndex(regions: ReadonlyArray<[number, number]>): (at: number) => boolean {
  const sorted = [...regions].sort((a, b) => a[0] - b[0]);
  const reach: number[] = [];
  for (const [, end] of sorted) reach.push(Math.max(end, reach[reach.length - 1] ?? -1));
  return (at) => {
    let lo = 0, hi = sorted.length - 1, last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid][0] <= at) { last = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return last >= 0 && at < reach[last];
  };
}

/** [start, end) of the argument list of every `@decorator(…)` in `text`, in
 *  start order. A region runs from just after the `(` to the closer that brings
 *  the bracket count back to zero (any bracket kind), strings skipped; an
 *  unclosed one is no region.
 *
 *  One lexing pass over the whole text, not one scan per decorator: per-start
 *  scans are O(n²) when many decorator look-alikes (say, examples inside a
 *  docstring) never close. The single pass equals the per-start scan whenever
 *  it reaches the `(` as code, because lexing from the same position in the
 *  same state is deterministic. A `(` it sees inside a string (only possible
 *  inside a multi-line backtick run) falls back to the per-start scan. */
function decoratorArgRegions(text: string): Array<[number, number]> {
  const starts = [...text.matchAll(/^[ \t]*@[\w.]+\(/gm)].map(m => m.index! + m[0].length);
  const out: Array<[number, number]> = [];
  const openAt = new Map<number, number>(); // bracket depth before the `(` → region start
  let next = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    // Decorators whose `(` this pass skipped inside a string.
    while (next < starts.length && starts[next] - 1 < i) {
      const region = scanDecoratorArgs(text, starts[next++]);
      if (region) out.push(region);
    }
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(text, i) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') {
      if (next < starts.length && starts[next] - 1 === i) openAt.set(depth, starts[next++]);
      depth++;
    } else if (c === ')' || c === ']' || c === '}') {
      depth--;
      const start = openAt.get(depth);
      if (start !== undefined) { out.push([start, i]); openAt.delete(depth); }
    }
  }
  while (next < starts.length) {
    const region = scanDecoratorArgs(text, starts[next++]);
    if (region) out.push(region);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

/** The per-start scan: the argument region of the decorator whose `(` ends
 *  just before `start`, or null when it never closes. */
function scanDecoratorArgs(text: string, start: number): [number, number] | null {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(text, i) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return [start, i];
      depth--;
    }
  }
  return null;
}

/** The first argument of a call whose arguments start at `text` (just after the
 *  opening parenthesis), up to the top-level `,` or `)` — across lines, as
 *  formatters wrap long calls. Null when `text` ends first. */
export function firstArgument(text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(text, i) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return text.slice(0, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return text.slice(0, i).trim();
  }
  return null;
}

/** The value of `expr` when it is string literals and `constants` joined by `+`;
 *  null otherwise (an f-string, a call, an unknown name). */
export function staticString(expr: string, constants: ReadonlyMap<string, string>): string | null {
  const parts: string[] = [];
  let rest = expr.trim();
  if (!rest) return null;
  for (;;) {
    const lit = /^(?:[rRuU]|[bB])?(["'])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(rest);
    const id = lit ? null : /^[A-Za-z_]\w*/.exec(rest);
    if (lit) parts.push(lit[2]);
    else if (id && constants.has(id[0])) parts.push(constants.get(id[0])!);
    else return null;
    rest = rest.slice((lit ?? id)![0].length).trimStart();
    if (!rest) return parts.join('');
    if (rest[0] !== '+') return null;
    rest = rest.slice(1).trimStart();
  }
}
