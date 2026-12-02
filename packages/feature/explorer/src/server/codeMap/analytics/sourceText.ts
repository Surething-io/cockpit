/**
 * Source text helpers for the maps' pattern tables — syntax only, no index.
 *
 * `stripComments` blanks comments so a pattern never matches prose (`// the
 * UPDATE above …`) while strings stay intact (the SQL a write pattern looks for
 * lives in strings). Comment characters become spaces and newlines are kept,
 * so offsets and line numbers do not move.
 *
 * `staticString` evaluates a route path argument when syntax settles it: string
 * literals and module-level string constants of the same file joined by `+`.
 */

const HASH_COMMENTS = new Set(['python']);
const SLASH_COMMENTS = new Set(['typescript', 'tsx', 'javascript', 'go', 'rust', 'java', 'c', 'cpp', 'csharp', 'kotlin', 'swift']);
/** Languages where `'` delimits a char / rune literal (`'a'`), not a string, and also appears alone (Rust lifetimes). */
const CHAR_QUOTE = new Set(['go', 'rust', 'java', 'c', 'cpp', 'csharp', 'kotlin', 'swift']);

/** `text` with every comment of `language` replaced by spaces (newlines kept).
 *  Unknown languages come back unchanged. Outside the model: JS regex literals
 *  containing a quote or `/*` (rare; they may blank a stretch of code). */
export function stripComments(text: string, language: string): string {
  const hash = HASH_COMMENTS.has(language);
  if (!hash && !SLASH_COMMENTS.has(language)) return text;
  const charQuote = CHAR_QUOTE.has(language);
  const out = text.split('');
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (hash && c === '#') {
      const end = text.indexOf('\n', i);
      blank(i, end < 0 ? n : end);
      i = end < 0 ? n : end;
    } else if (!hash && c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      blank(i, end < 0 ? n : end);
      i = end < 0 ? n : end;
    } else if (!hash && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === '`' || (c === "'" && !charQuote)) {
      i = skipString(text, i, hash);
    } else if (c === "'" && charQuote) {
      // A char literal: 'x' or '\n'. Anything else is a lone quote (a lifetime).
      const m = /^'(?:\\.[^']{0,8}|[^'\\\n])'/.exec(text.slice(i, i + 12));
      i += m ? m[0].length : 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

/** Index just past the string starting at `start`. Python triple quotes span
 *  lines; any other quote that meets a newline ends there (unterminated). */
function skipString(text: string, start: number, python: boolean): number {
  const q = text[start];
  if (python && text.startsWith(q.repeat(3), start)) {
    const end = text.indexOf(q.repeat(3), start + 3);
    return end < 0 ? text.length : end + 3;
  }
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

/** Module-level `NAME = "…"` string constants (Python, JS/TS `const`/`let`/`var`,
 *  optionally exported or annotated). Only lines starting in column 0. */
export function moduleStringConstants(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /^(?:export\s+)?(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*(?::\s*[\w.[\]| ]+)?=\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2\s*;?\s*$/gm;
  for (const m of text.matchAll(re)) {
    // A name assigned twice is not a constant.
    if (out.has(m[1])) out.set(m[1], '\u0000');
    else out.set(m[1], m[3]);
  }
  for (const [k, v] of out) if (v === '\u0000') out.delete(k);
  return out;
}

/** The first argument of a call whose arguments start at `text` (just after the
 *  opening parenthesis), up to the top-level `,` or `)`. Null when the line ends first. */
export function firstArgument(text: string): string | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(text, i, false) - 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return text.slice(0, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return text.slice(0, i).trim();
    else if (c === '\n') return null;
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
