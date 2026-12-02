import { describe, expect, it } from 'vitest';
import { firstArgument, moduleStringConstants, staticString, stripComments } from './sourceText';
import { buildArchitectureMaps } from './architectureMaps';
import type { EdgesFile } from '../projectGraph/edges';

const W = 'UPDATE orders SET x = 1';

/**
 * Contract: a write pattern never matches inside a comment, in any comment form
 * of any language the maps read; the same text in code or in a string still
 * matches, however comment-like the string looks. Offsets and lines never move.
 */
describe('stripComments', () => {
  // [language, source, does `UPDATE orders` survive]
  const ROWS: Array<[string, string, boolean]> = [
    ['typescript', `// ${W}\nf();`, false],
    ['typescript', `f(); // ${W}`, false],
    ['typescript', `/* ${W} */ f();`, false],
    ['typescript', `/**\n * ${W}\n */\nf();`, false],
    ['tsx', `{/* ${W} */}`, false],
    ['javascript', `// ${W}`, false],
    ['go', `// ${W}`, false],
    ['go', `/* ${W} */`, false],
    ['rust', `// ${W}`, false],
    ['rust', `/// ${W}`, false],
    ['python', `# ${W}`, false],
    ['python', `x = 1  # ${W}`, false],
    // Strings keep their text — the SQL lives there.
    ['typescript', `db.query("${W}")`, true],
    ['typescript', `db.query('${W}')`, true],
    ['typescript', `db.query(\`${W}\`)`, true],
    ['typescript', `const u = "http://x"; db.query("${W}")`, true],
    ['typescript', `const s = "/* not a comment"; db.query("${W}")`, true],
    ['typescript', `const s = '// nor this'; db.query('${W}')`, true],
    ['typescript', `const s = "a \\" // b"; db.query("${W}")`, true],
    ['go', "q := `" + W + "`", true],
    ['go', `r := '/'; db.Exec("${W}")`, true],
    ['rust', `fn f<'a>(x: &'a str) { db.execute("${W}") }`, true],
    ['python', `cur.execute("${W}")`, true],
    ['python', `cur.execute("# ${W}")`, true],
    ['python', `cur.execute("""\n# not a comment\n${W}\n""")`, true],
    ['python', `cur.execute('${W}')  # trailing`, true],
    // Unknown languages are left alone.
    ['lean', `-- ${W}`, true],
  ];
  it.each(ROWS)('%s: %j → kept=%s', (language, src, kept) => {
    const out = stripComments(src, language);
    expect(out.length).toBe(src.length);
    expect(out.split('\n').length).toBe(src.split('\n').length);
    expect(out.includes('UPDATE orders')).toBe(kept);
  });
});

describe('route paths settled by syntax', () => {
  const consts = moduleStringConstants([
    'ACCOUNT_BOT = "/accounts/{id}/bot"',
    "export const API = '/api';",
    'const TYPED: string = "/typed";',
    'TWICE = "/a"',
    'TWICE = "/b"',
    '    INDENTED = "/no"',
    'NOT_STR = 3',
  ].join('\n'));

  it('collects module-level string constants only, a name assigned twice excluded', () => {
    expect(Object.fromEntries(consts)).toEqual({ ACCOUNT_BOT: '/accounts/{id}/bot', API: '/api', TYPED: '/typed' });
  });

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
    ['"/x"', null],
  ])('firstArgument(%s) = %j', (args, first) => {
    expect(firstArgument(args)).toBe(first);
  });
});

describe('maps read patterns over comment-free source', () => {
  const fn = (qualifiedName: string, startLine: number, endLine: number, declLine = startLine) =>
    ({ qualifiedName, kind: 'function', declLine, startLine, endLine });
  const file = (path: string, language: string, functions: EdgesFile['functions']): EdgesFile =>
    ({ path, language, imports: [], importedFromOutside: [], functions, calls: [] });

  it('a write named in a comment is not a write; one in a string is', () => {
    const src = [
      'export function a() {',
      '  // The UPDATE above already threw, so this is safe.',
      '  /* in-lock check + UPDATE WHERE guard */',
      '  return 1;',
      '}',
      'export function b() { return sql`UPDATE orders SET x = 1`; }',
    ].join('\n');
    const m = buildArchitectureMaps({ directory: 'p', files: [file('p/a.ts', 'typescript', [fn('a', 1, 5), fn('b', 6, 6)])], readSource: () => src });
    expect(m.states).toEqual([{ state: 'table orders', writers: [{ fn: 'p/a.ts#b', declLine: 6 }] }]);
  });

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
    ].join('\n');
    const fns = ['connections', 'rm', 'built', 'sync', 'commented', 'patched'].map((name, i) => fn(name, 2 + 2 * i, 3 + 2 * i, 3 + 2 * i));
    const m = buildArchitectureMaps({ directory: 'p', files: [file('p/r.py', 'python', fns)], readSource: () => src });
    expect(m.entries.map((e) => e.id).sort()).toEqual([
      'COMMAND sync',
      'DELETE rm',
      'GET /accounts/{id}/bot/connections',
      'PATCH patched (path: f"/items/{ITEM}")',
      'POST built (path: build_path("x"))',
    ]);
  });
});
