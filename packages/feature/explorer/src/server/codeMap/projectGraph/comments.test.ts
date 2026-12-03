import { describe, expect, it } from 'vitest';
import { blankRanges, commentRanges } from './comments';
import { getServerParser, type ServerGrammarId } from './serverTreeSitter';

const W = 'UPDATE orders SET x = 1';

/**
 * Contract: in every grammar the index parses, text inside a comment of any
 * form is blanked, and nothing outside one is — strings (where SQL lives), raw
 * strings, regex literals and JSX text keep their text. Offsets and lines never
 * move. The parse tree decides; no lexer is re-implemented here.
 */
describe('comment ranges from the parse tree', () => {
  // [grammar, source, does `UPDATE orders` survive]
  const ROWS: Array<[ServerGrammarId, string, boolean]> = [
    ['typescript', `// ${W}\nf();`, false],
    ['typescript', `f(); // ${W}`, false],
    ['typescript', `/* ${W} */ f();`, false],
    ['typescript', `/**\n * ${W}\n */\nf();`, false],
    ['tsx', `const e = <p>{/* ${W} */}</p>;`, false],
    ['javascript', `// ${W}`, false],
    ['go', `package m\n// ${W}`, false],
    ['go', `package m\n/* ${W} */`, false],
    ['rust', `// ${W}`, false],
    ['rust', `/// ${W}\nfn f() {}`, false],
    ['rust', `/* outer /* inner */ ${W} */ fn f() {}`, false],
    ['python', `# ${W}`, false],
    ['python', `x = 1  # ${W}`, false],
    ['lean', `-- ${W}\ndef x := 1`, false],
    ['lean', `/- ${W} -/\ndef x := 1`, false],
    // Outside comments the text stays, however comment-like its surroundings.
    ['typescript', `db.query("${W}")`, true],
    ['typescript', `db.query(\`${W}\`)`, true],
    ['typescript', `const u = "http://x"; db.query("${W}")`, true],
    ['typescript', `const s = "/* no"; db.query("${W}")`, true],
    ['typescript', `const r = /^https?:\\/\\//; db.query("${W}")`, true],
    ['typescript', `const r = /["']/; db.query("${W}")`, true],
    ['tsx', `const e = <p>Use src/*.ts // x</p>;\ndb.query("${W}");`, true],
    ['typescript', `const t = \`a \${\`b /* \${x}\`} c\`; db.query("${W}")`, true],
    ['go', `package m\nvar sep = \`\\\\\`\nvar g = \`x/*\`\nfunc f() { db.Exec("${W}") }`, true],
    ['rust', `fn f() { let s = r"\\\\"; let g = "x/*"; db.execute("${W}"); }`, true],
    ['rust', `fn f() { let s = r#"a "q" // no"#; db.execute("${W}"); }`, true],
    ['python', `cur.execute("# ${W}")`, true],
    ['python', `cur.execute("""\n# not a comment\n${W}\n""")`, true],
    ['lean', `def s := "-- ${W}"`, true],
  ];
  it.each(ROWS)('%s: %j → kept=%s', async (grammar, src, kept) => {
    const tree = (await getServerParser(grammar)).parse(src)!;
    try {
      const out = blankRanges(src, commentRanges(tree.rootNode));
      expect(out.length).toBe(src.length);
      expect(out.split('\n').length).toBe(src.split('\n').length);
      expect(out.includes('UPDATE orders')).toBe(kept);
    } finally {
      tree.delete();
    }
  });

  it('offsets are JS string offsets, also after non-ASCII text', async () => {
    const src = 'const s = "中文😀"; // 注释 UPDATE a\nconst j = 1;';
    const tree = (await getServerParser('typescript')).parse(src)!;
    try {
      const [range] = commentRanges(tree.rootNode);
      expect(src.slice(...range)).toBe('// 注释 UPDATE a');
    } finally {
      tree.delete();
    }
  });
});
