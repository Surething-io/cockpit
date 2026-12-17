import { describe, expect, it } from 'vitest';
import { firstArgument, staticString } from './sourceText';
import { tryGetHandler } from '../handlers';
import type { GrammarId } from '../../../common/syntax/languageMap';

/** What the maps get for a file of `language`: its handler's proof, or none. */
const moduleStringConstants = (text: string, language: string, decls: ReadonlyMap<string, number>) =>
  tryGetHandler(language as GrammarId)?.moduleStringConstants(text, decls) ?? new Map<string, string>();
import { buildArchitectureMaps } from './architectureMaps';
import type { EdgesFile } from '../projectGraph/edges';

describe('route paths settled by syntax', () => {
  /**
   * A name is substituted only when syntax proves its value, without listing
   * any language's binding forms: a JS/TS module-level `const` (the language
   * forbids rebinding it); a Python module-level `NAME = "…"` whose every other
   * occurrence in the file sits inside a decorator's arguments — any other use,
   * read or write, of any form, leaves the value unknown.
   */
  const PY = (body: string[]) => ['P = "/p"', ...body, '@router.get(P + "/x")', 'def h(): pass'].join('\n');
  it.each([
    ['python: only the definition and decorators', 'python', PY(['@router.post(P)', 'def g(): pass']), '/p'],
    ['python: annotated', 'python', 'P: str = "/p"\n@router.get(P)\ndef h(): pass', '/p'],
    ['python: assigned twice', 'python', PY(['P = "/q"']), undefined],
    ['python: augmented', 'python', PY(['P += "/v1"']), undefined],
    ['python: tuple unpacking', 'python', PY(['P, Q = a, b']), undefined],
    ['python: walrus', 'python', PY(['if (P := make()): pass']), undefined],
    ['python: for target', 'python', PY(['for P in items: pass']), undefined],
    ['python: with target', 'python', PY(['with open(x) as P: pass']), undefined],
    ['python: list destructuring', 'python', PY(['[P] = [make()]']), undefined],
    ['python: global rebinding', 'python', PY(['def f():', '    global P', '    P = make()']), undefined],
    ['python: any read elsewhere', 'python', PY(['print(P)']), undefined],
    ['python: walrus inside a decorator', 'python', PY(['@router.get((P := "/z"))', 'def z(): pass']), undefined],
    ['python: indented definition', 'python', '    P = "/p"\n@router.get(P)\ndef h(): pass', undefined],
    ['python: attribute of the same name is another name', 'python', PY(['obj.P = 1']), '/p'],
    ['ts: module const', 'typescript', "export const P = '/p';\nlet x = P;\nfunction f(P: string) { return P; }", '/p'],
    ['ts: typed const', 'typescript', 'const P: string = "/p";', '/p'],
    ['ts: let is not a constant', 'typescript', 'let P = "/p";', undefined],
    ['ts: var is not a constant', 'typescript', 'var P = "/p";', undefined],
    ['ts: indented const is not module-level', 'typescript', 'function f() {\n  const P = "/p";\n}', undefined],
    ['go: not evaluated', 'go', 'const P = "/p"', undefined],
    // The definition must be a module-level declaration the parse tree recorded
    // (`decls`: name → line); a look-alike inside a string is none.
    ['python: a definition inside a docstring', 'python', 'DOC = """\nP = "/fake"\n"""\n@router.get(P)\ndef h(): pass', undefined, { DOC: 1 }],
    ['python: the declaration is on another line', 'python', PY([]), undefined, { P: 4 }],
    ['python: a star import may bind it', 'python', 'from settings import *\nP = "/p"\n@router.get(P)\ndef h(): pass', undefined, { P: 2 }],
    ['ts: a definition inside a template literal', 'typescript', 'const T = `\nconst P = "/fake";\n`;', undefined, { T: 1 }],
    ['python: no declarations given proves nothing', 'python', PY([]), undefined, {}],
  ])('%s', (_name, language, text, value, decls: Record<string, number> = { P: 1 }) => {
    expect(moduleStringConstants(text, language, new Map(Object.entries(decls))).get('P')).toBe(value);
  });

  /** The per-constant-rescan implementation this replaced, kept as the oracle:
   *  the linear version must answer identically on every input. */
  function reference(text: string, language: string, decls: ReadonlyMap<string, number>): Map<string, string> {
    const out = new Map<string, string>();
    const lineOf = (offset: number) => text.slice(0, offset).split('\n').length;
    const declared = (name: string, offset: number) => decls.get(name) === lineOf(offset);
    if (language === 'typescript') {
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
    if (/^[ \t]*from\s+\S+\s+import\s+\*/m.test(text)) return out;
    const re = /^([A-Za-z_]\w*)\s*(?::\s*[\w.[\]| ]+)?=\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2\s*$/gm;
    const regions: Array<[number, number]> = [];
    for (const m of text.matchAll(/^[ \t]*@[\w.]+\(/gm)) {
      const start = m.index! + m[0].length;
      let depth = 0;
      for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (c === '"' || c === "'" || c === '`') {
          let j = i + 1;
          while (j < text.length && text[j] !== c && !(text[j] === '\n' && c !== '`')) j += text[j] === '\\' ? 2 : 1;
          i = (j < text.length && text[j] === c ? j + 1 : j) - 1;
          continue;
        }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          if (depth === 0) { regions.push([start, i]); break; }
          depth--;
        }
      }
    }
    const inDecorator = (at: number) => regions.some(([from, to]) => from <= at && at < to);
    for (const m of text.matchAll(re)) {
      const name = m[1];
      const definition = m.index!;
      if (!declared(name, definition)) continue;
      const uses = [...text.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, 'g'))];
      const proven = uses.every((u) => u.index === definition
        || (inDecorator(u.index!) && !/^\s*:=/.test(text.slice(u.index! + name.length))));
      if (proven) out.set(name, m[3]);
    }
    return out;
  }

  it('answers exactly as the per-constant rescan did, over generated files', () => {
    let seed = 7;
    const pick = <T,>(xs: readonly T[]) => xs[(seed = (seed * 48271) % 2147483647) % xs.length];
    const names = ['P', 'Q', 'PQ', 'P_2', 'x'];
    const py = [
      (n: string) => `${n} = "/${n.toLowerCase()}"`, (n: string) => `${n}: str = '/t'`, (n: string) => `    ${n} = "/in"`,
      (n: string) => `@router.get(${n} + "/a")`, (n: string) => `@app.post(\n    ${n},\n    tags=["${n}"],\n)`,
      (n: string) => `@router.get((${n} := "/w"))`, (n: string) => `print(${n})`, (n: string) => `obj.${n} = 1`,
      (n: string) => `${n}${n} = 2`, (n: string) => `s = "${n}"`, () => 'def h(): pass', () => 'from m import *',
      (n: string) => `@deco(${n}, f(${n}[0]))`, (n: string) => `y = ${n}x`,
      // Unclosed decorators, decorator look-alikes in docstrings and strings,
      // stray closers, and backticks (a multi-line string to this lexer).
      (n: string) => `@router.get(${n} + "/open"`, () => '"""', (n: string) => `    @app.get(${n}`,
      (n: string) => `s = "@router.get(${n}"`, () => ')', () => ']]', () => 'x = `', (n: string) => `@b.c(\`${n}\`)`,
      (n: string) => `@outer(@inner(${n})`,
    ];
    const ts = [
      (n: string) => `export const ${n} = '/${n}';`, (n: string) => `const ${n}: string = "/t";`, (n: string) => `  const ${n} = "/in";`,
      (n: string) => `let ${n} = "/l";`, (n: string) => `f(${n});`, (n: string) => `const ${n} = \`/tpl\`;`,
    ];
    for (let round = 0; round < 2000; round++) {
      const language = round % 3 === 0 ? 'typescript' : 'python';
      const pool = language === 'python' ? py : ts;
      const lines = Array.from({ length: 2 + (round % 16) }, () => pick(pool)(pick(names)));
      const text = lines.join('\n');
      const decls = new Map<string, number>();
      lines.forEach((line, i) => { const m = /^(?:export\s+)?(?:const\s+)?([A-Za-z_]\w*)/.exec(line); if (m && pick([true, true, false])) decls.set(m[1], i + 1); });
      expect(moduleStringConstants(text, language, decls), text).toEqual(reference(text, language, decls));
    }
  });

  it('stays linear when thousands of decorator look-alikes never close', () => {
    // A docstring full of unclosed examples: each one used to rescan the rest.
    const text = ['P = "/p"', '"""', ...Array.from({ length: 4000 }, (_, i) => `@router.get(P + "/ex${i}"`), '"""', '@router.get(P)', 'def h(): pass'].join('\n');
    const started = performance.now();
    moduleStringConstants(text, 'python', new Map([['P', 1]]));
    expect(performance.now() - started).toBeLessThan(100); // 300 ms+ before
  });

  it('stays linear in the text for thousands of constants', () => {
    const n = 8000;
    const lines = [
      ...Array.from({ length: n }, (_, i) => `C${i} = "/c${i}"`),
      ...Array.from({ length: n }, (_, i) => `@router.get(C${i})\ndef h${i}(): pass`),
    ];
    const decls = new Map(Array.from({ length: n }, (_, i) => [`C${i}`, i + 1] as const));
    const started = performance.now();
    const found = moduleStringConstants(lines.join('\n'), 'python', decls);
    expect(found.size).toBe(n);
    expect(performance.now() - started).toBeLessThan(300); // 700 ms+ before; 100 flaked on slow CI runners
  });

  const consts = new Map([['ACCOUNT_BOT', '/accounts/{id}/bot'], ['API', '/api']]);

  it.each([
    ['"/x"', '/x'],
    ["'/x'", '/x'],
    ['ACCOUNT_BOT + "/connections"', '/accounts/{id}/bot/connections'],
    ['API + "/v1" + "/x"', '/api/v1/x'],
    ['r"/raw"', '/raw'],
    ['""', ''],
    ['f"/{x}"', null],
    ['UNKNOWN + "/x"', null],
    ['TWICE', null],
    ['make_path("x")', null],
    ['"/x" if a else "/y"', null],
  ])('staticString(%s) = %j', (expr, value) => {
    expect(staticString(expr, consts)).toBe(value);
  });

  it.each([
    ['"/x", response_model=A)', '"/x"'],
    ['P + "/a(b)", tags=["t"])', 'P + "/a(b)"'],
    [')', ''],
    ['\n    "/x",\n    tags=["t"],\n)', '"/x"'],
    ['"/x"', null],
  ])('firstArgument(%s) = %j', (args, first) => {
    expect(firstArgument(args)).toBe(first);
  });
});

describe('decorator entry ids', () => {
  const fn = (qualifiedName: string, startLine: number, endLine: number, declLine = startLine) =>
    ({ qualifiedName, kind: 'function', declLine, startLine, endLine });
  const file = (path: string, language: string, functions: EdgesFile['functions']): EdgesFile =>
    ({ path, language, imports: [], importedFromOutside: [], functions, calls: [] });

  it('decorator entry ids: a settled path, the handler for an empty path, the expression otherwise; never a fragment', () => {
    const src = [
      'ACCOUNT_BOT = "/accounts/{id}/bot"',
      '@router.get(ACCOUNT_BOT + "/connections")',
      'def connections(): pass',
      '@router.delete("")',
      'def rm(): pass',
      '@router.post(build_path("x"), tags=["a"])',
      'def built(): pass',
      '@cli.command()',
      'def sync(): pass',
      '# @router.put("/commented")',
      'def commented(): pass',
      '@router.patch(f"/items/{ITEM}")',
      'def patched(): pass',
      '@router.get(',
      '    "/items/{item_id}",',
      '    response_model=Item,',
      ')',
      'def read_item(): pass',
    ].join('\n');
    const fns = ['connections', 'rm', 'built', 'sync', 'commented', 'patched'].map((name, i) => fn(name, 2 + 2 * i, 3 + 2 * i, 3 + 2 * i));
    fns.push(fn('read_item', 14, 18, 18));
    const m = buildArchitectureMaps({
      directory: 'p', files: [file('p/r.py', 'python', fns)], readSource: () => src,
      moduleConstants: () => new Map([['ACCOUNT_BOT', 1]]),
    });
    expect(m.entries.map((e) => e.id).sort()).toEqual([
      'COMMAND sync',
      'DELETE rm',
      'GET /accounts/{id}/bot/connections',
      'GET /items/{item_id}',
      'PATCH patched (path: f"/items/{ITEM}")',
      'POST built (path: build_path("x"))',
    ]);
  });
});
