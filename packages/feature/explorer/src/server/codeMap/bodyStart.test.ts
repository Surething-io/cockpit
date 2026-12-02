import { describe, expect, it } from 'vitest';
import { getServerParser, type ServerGrammarId } from './projectGraph/serverTreeSitter';
import { computeBodyStarts, type BodyStartTarget } from './bodyStart';

const fn = (qualifiedName: string, declLine: number, endLine: number, kind = 'function'): BodyStartTarget =>
  ({ qualifiedName, kind, declLine, endLine });

async function starts(grammar: ServerGrammarId, src: string, targets: BodyStartTarget[]) {
  const tree = (await getServerParser(grammar)).parse(src)!;
  try { return Object.fromEntries(computeBodyStarts(tree.rootNode, targets)); } finally { tree.delete(); }
}

describe('where a body starts', () => {
  it('TS: a block body starts at its first statement, an expression body on its own line', async () => {
    const src = [
      'function block(x: number) {',          // 1
      '  return x;',                          // 2
      '}',                                    // 3
      'function inline(x: number) { if (x) return 1;', // 4
      '  return 0;',                          // 5
      '}',                                    // 6
      'export const isX = (a: A) => a.kind === "x" &&', // 7
      '  a.ok;',                              // 8
      'class C {',                            // 9
      '  m(x: number) {',                     // 10
      '    return x;',                        // 11
      '  } }',                                // 12 class closes on the method's last line
    ].join('\n');
    expect(await starts('typescript', src, [fn('block', 1, 3), fn('inline', 4, 6), fn('isX', 7, 8), fn('C>m', 10, 12, 'method')]))
      .toEqual({ block: 2, inline: 4, isX: 7, 'C>m': 11 });
  });

  it('Python (decorated), Go, Rust: the first statement of the block', async () => {
    expect(await starts('python', '@dec\ndef f(x):\n    return x\n', [fn('f', 2, 3)])).toEqual({ f: 3 });
    expect(await starts('go', 'package p\nfunc f(x int) int {\n\treturn x\n}\n', [fn('f', 2, 4)])).toEqual({ f: 3 });
    expect(await starts('rust', 'fn f(x: i32) -> i32 {\n    x\n}\n', [fn('f', 1, 3)])).toEqual({ f: 2 });
  });
});
