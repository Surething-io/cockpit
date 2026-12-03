import { describe, expect, it } from 'vitest';
import { getServerParser, type ServerGrammarId } from './projectGraph/serverTreeSitter';
import { computeComplexity } from './complexity';
import { getHandler } from './handlers';

async function cx(grammar: ServerGrammarId, src: string, symbols: Array<{ qualifiedName: string; startLine: number; endLine: number; kind?: string }>) {
  const tree = (await getServerParser(grammar)).parse(src)!;
  try {
    return Object.fromEntries(computeComplexity(tree.rootNode, getHandler(grammar).decisions, symbols.map((s) => ({ kind: 'function', ...s }))));
  } finally {
    tree.delete();
  }
}

describe('cyclomatic complexity', () => {
  it('TypeScript: branches, loops, cases (not default), catch, ternary and short-circuit operators', async () => {
    const src = [
      'function f(a) {',
      '  if (a && b || c ?? d) {} else if (x) {}',        // if ×2, && || ?? → 5
      '  for (;;) {} for (const k in o) {} while (a) {} do {} while (a);', // 4
      '  switch (a) { case 1: break; default: }',        // 1
      '  try {} catch (e) {}',                            // 1
      '  return a ? 1 : 2;',                              // 1
      '}',
      'function g() { return 1; }',
    ].join('\n');
    expect(await cx('typescript', src, [{ qualifiedName: 'f', startLine: 1, endLine: 7 }, { qualifiedName: 'g', startLine: 8, endLine: 8 }]))
      .toEqual({ f: 13, g: 1 });
  });

  it('Python: elif, and/or, except, conditional expression, comprehension clauses, match cases', async () => {
    const src = [
      'def f(a):',
      '    if a and b or c:',     // if, and, or → 3
      '        pass',
      '    elif x:',              // 1
      '        pass',
      '    for i in y:',          // 1
      '        pass',
      '    while a:',             // 1
      '        pass',
      '    try:',
      '        pass',
      '    except E:',            // 1
      '        pass',
      '    z = 1 if a else 2',    // 1
      '    w = [i for i in y if i]', // for_in_clause, if_clause → 2
      '    match a:',
      '        case 1:',          // 1
      '            pass',
      '        case _:',          // 1
      '            pass',
    ].join('\n');
    expect(await cx('python', src, [{ qualifiedName: 'f', startLine: 1, endLine: 20 }])).toEqual({ f: 13 });
  });

  it('Go and Rust: cases and arms, && / ||', async () => {
    const go = 'package p\nfunc f(a int) {\n  if a > 1 && b || c {}\n  for {}\n  switch a { case 1: default: }\n  select { case <-ch: }\n}\n';
    expect(await cx('go', go, [{ qualifiedName: 'f', startLine: 2, endLine: 7 }])).toEqual({ f: 7 });
    const rust = 'fn f(a: i32) {\n  if a > 1 && b || c {}\n  while a {} for i in v {} loop {}\n  match a { 1 => {}, _ => {} }\n}\n';
    expect(await cx('rust', rust, [{ qualifiedName: 'f', startLine: 1, endLine: 5 }])).toEqual({ f: 9 });
  });

  it('a decision belongs to the innermost function symbol, and classes get no score', async () => {
    const src = 'class K {\n  m(a) {\n    if (a) {}\n  }\n}\nfunction outer() {\n  const cb = (x) => x ? 1 : 2;\n  function inner() { if (y) {} }\n}\n';
    expect(await cx('typescript', src, [
      { qualifiedName: 'K', startLine: 1, endLine: 5, kind: 'class' },
      { qualifiedName: 'K>m', startLine: 2, endLine: 4, kind: 'method' },
      { qualifiedName: 'outer', startLine: 6, endLine: 9 },
      { qualifiedName: 'outer>inner', startLine: 8, endLine: 8 },
    ])).toEqual({ 'K>m': 2, outer: 2, 'outer>inner': 2 });
  });
});
