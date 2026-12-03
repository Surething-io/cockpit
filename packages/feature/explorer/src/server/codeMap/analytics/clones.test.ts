import { describe, expect, it } from 'vitest';
import { getServerParser, type ServerGrammarId } from '../projectGraph/serverTreeSitter';
import { computeFingerprints, findClonePairs, groupClonePairs, type CloneTarget, type CloneUnit } from './clones';

type Fn = { qualifiedName: string; startLine: number; endLine: number; kind?: string };

async function units(grammar: ServerGrammarId, filePath: string, src: string, fns: Fn[], minNodes = 5): Promise<CloneUnit[]> {
  const tree = (await getServerParser(grammar)).parse(src)!;
  try {
    const targets: CloneTarget[] = fns.map(f => ({ kind: 'function', declLine: f.startLine, ...f }));
    return await computeFingerprints(tree.rootNode, filePath, targets, { minLines: 1, minNodes });
  } finally {
    tree.delete();
  }
}

const pairNames = (pairs: Awaited<ReturnType<typeof findClonePairs>>) =>
  pairs.map(p => [p.a.qualifiedName, p.b.qualifiedName, p.score]);

describe('structural clones', () => {
  it('TypeScript: renamed locals, fields and literals still score 1.0', async () => {
    const src = [
      'function alpha(xs) {',
      '  const ys = xs.filter(x => x.kind === "a");',
      '  return ys.map(y => y.total + 1);',
      '}',
      'function beta(items) {',
      '  const kept = items.filter(i => i.state === "b");',
      '  return kept.map(k => k.amount + 2);',
      '}',
    ].join('\n');
    const u = await units('typescript', 'a.ts', src, [
      { qualifiedName: 'alpha', startLine: 1, endLine: 4 },
      { qualifiedName: 'beta', startLine: 5, endLine: 8 },
    ]);
    expect(pairNames(await findClonePairs(u, 0.82))).toEqual([['alpha', 'beta', 1]]);
  });

  it('keeps called names and operators: a different call or operator lowers the score', async () => {
    const src = [
      'function alpha(xs) {',
      '  const ys = xs.filter(x => x.kind === "a");',
      '  return ys.map(y => y.total + 1);',
      '}',
      'function gamma(xs) {',
      '  const ys = xs.some(x => x.kind !== "a");',
      '  return ys.reduce(y => y.total - 1);',
      '}',
    ].join('\n');
    const u = await units('typescript', 'a.ts', src, [
      { qualifiedName: 'alpha', startLine: 1, endLine: 4 },
      { qualifiedName: 'gamma', startLine: 5, endLine: 8 },
    ]);
    expect(await findClonePairs(u, 0.82)).toEqual([]);
    const [loose] = await findClonePairs(u, 0.01);
    expect(loose.score).toBeGreaterThan(0);
    expect(loose.score).toBeLessThan(0.82);
  });

  it('Python: works across files, and ignores comments', async () => {
    const a = await units('python', 'a.py', [
      'def load(rows):',
      '    # keep the active ones',
      '    out = [r for r in rows if r.active]',
      '    return sorted(out, key=lambda r: r.created)',
    ].join('\n'), [{ qualifiedName: 'load', startLine: 1, endLine: 4 }]);
    const b = await units('python', 'b.py', [
      'def fetch(items):',
      '    res = [i for i in items if i.enabled]',
      '    return sorted(res, key=lambda i: i.updated)',
    ].join('\n'), [{ qualifiedName: 'fetch', startLine: 1, endLine: 3 }]);
    expect((await findClonePairs([...a, ...b], 0.82)).map(p => [p.a.filePath, p.b.filePath, p.score])).toEqual([['a.py', 'b.py', 1]]);
  });

  it('never pairs a function with one nested inside it, and charges nested bodies to the inner function', async () => {
    const src = [
      'function outer(xs) {',
      '  function inner(ys) {',
      '    const zs = ys.filter(y => y.ok);',
      '    return zs.map(z => z.v);',
      '  }',
      '  const zs = xs.filter(x => x.ok);',
      '  return zs.map(z => z.v);',
      '}',
    ].join('\n');
    const u = await units('typescript', 'a.ts', src, [
      { qualifiedName: 'outer', startLine: 1, endLine: 8 },
      { qualifiedName: 'outer.inner', startLine: 2, endLine: 5 },
    ]);
    expect(u.map(x => x.qualifiedName).sort()).toEqual(['outer', 'outer.inner']);
    expect(await findClonePairs(u, 0.5)).toEqual([]);
  });

  it('drops functions under the size floor', async () => {
    const tree = (await getServerParser('typescript')).parse('function f() {\n  return 1;\n}\n')!;
    try {
      const target = { qualifiedName: 'f', kind: 'function', startLine: 1, endLine: 3, declLine: 1 };
      expect(await computeFingerprints(tree.rootNode, 'a.ts', [target])).toEqual([]);
      expect(await computeFingerprints(tree.rootNode, 'a.ts', [target], { minLines: 1, minNodes: 1 })).toHaveLength(1);
    } finally {
      tree.delete();
    }
  });

  it('prefix filtering finds the same pairs as comparing every pair', async () => {
    const bodies = [
      'const a = xs.filter(x => x.k); return a.map(y => y.v + 1);',
      'const b = xs.filter(x => x.k); return b.map(y => y.v - 1);',
      'for (const x of xs) { if (x.k) out.push(x.v); } return out;',
      'for (const x of xs) { if (x.k && x.j) out.push(x.v); } return out;',
      'try { return run(xs); } catch (e) { log(e); return null; }',
      'const b = xs.filter(x => x.k); return b.map(y => y.v * 2);',
    ];
    const src = bodies.map((b, i) => `function f${i}(xs, out) {\n  ${b}\n}`).join('\n');
    const u = await units('typescript', 'a.ts', src, bodies.map((_, i) => ({ qualifiedName: `f${i}`, startLine: 3 * i + 1, endLine: 3 * i + 3 })), 1);
    for (const t of [0.5, 0.6, 0.7, 0.8, 0.9]) {
      const brute: string[] = [];
      for (let i = 0; i < u.length; i++) for (let j = i + 1; j < u.length; j++) {
        const [x, y] = [new Set(u[i].fingerprints), new Set(u[j].fingerprints)];
        const shared = [...x].filter(v => y.has(v)).length;
        if (shared / (x.size + y.size - shared) >= t) brute.push(`${u[i].qualifiedName}-${u[j].qualifiedName}`);
      }
      const fast = (await findClonePairs(u, t)).map(p => `${p.a.qualifiedName}-${p.b.qualifiedName}`);
      expect(fast.sort()).toEqual(brute.sort());
    }
  });

  it('groups pairs into connected components, strongest and biggest first', () => {
    const fn = (q: string, nodes: number) => ({ filePath: 'a.ts', qualifiedName: q, startLine: q.charCodeAt(0), endLine: q.charCodeAt(0), declLine: q.charCodeAt(0), nodes });
    const [a, b, c, d, e] = [fn('a', 30), fn('b', 30), fn('c', 30), fn('d', 90), fn('e', 90)];
    const groups = groupClonePairs([
      { score: 0.9, a, b }, { score: 0.85, a: b, b: c }, { score: 0.9, a: d, b: e },
    ]);
    expect(groups.map(g => [g.members.map(m => m.qualifiedName).join(''), g.minScore, g.maxScore, g.pairs]))
      .toEqual([['de', 0.9, 0.9, 1], ['abc', 0.85, 0.9, 2]]);
  });
});
