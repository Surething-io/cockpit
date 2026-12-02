import { describe, expect, it } from 'vitest';
import { crapScore, functionCrap, matchCoverageFiles, mergeFileCoverage, parseCoverage, type CrapTarget } from './crap';

const fn = (qualifiedName: string, startLine: number, endLine: number, complexity: number, declLine = startLine): CrapTarget =>
  ({ qualifiedName, kind: 'function', startLine, endLine, declLine, complexity });
const branchesOn = (cov: ReturnType<typeof parseCoverage> extends Map<string, infer F> ? F : never, line: number) =>
  [...cov.branches.values()].filter(b => b.line === line).map(b => b.taken);

describe('coverage reports', () => {
  it('LCOV: line hits and branch records per file', () => {
    const r = parseCoverage([
      'TN:', 'SF:/repo/src/a.ts', 'DA:1,3', 'DA:2,0', 'BRDA:2,0,0,1', 'BRDA:2,0,1,-', 'end_of_record',
      'SF:src/b.ts', 'DA:5,1', 'end_of_record',
    ].join('\n'));
    expect([...r.keys()]).toEqual(['/repo/src/a.ts', 'src/b.ts']);
    expect([...r.get('/repo/src/a.ts')!.lines]).toEqual([[1, 3], [2, 0]]);
    expect(branchesOn(r.get('/repo/src/a.ts')!, 2)).toEqual([1, 0]);
  });

  it('LCOV: function records give call counts and ranges, with or without an end line', () => {
    const r = parseCoverage([
      'SF:a.ts', 'FN:1,price', 'FN:9,refund', 'FNDA:2,price', 'FNDA:0,refund', 'end_of_record',
      'SF:b.py', 'FN:13,13,Cart.__init__', 'FN:24,24,Refund.__init__', 'FNDA:1,Cart.__init__', 'FNDA:0,Refund.__init__', 'end_of_record',
    ].join('\n'));
    expect([...r.get('a.ts')!.calls.values()]).toEqual([{ start: 1, end: 1, calls: 2 }, { start: 9, end: 9, calls: 0 }]);
    expect([...r.get('b.py')!.calls.values()]).toEqual([{ start: 13, end: 13, calls: 1 }, { start: 24, end: 24, calls: 0 }]);
  });

  it('a name used twice in one file (two classes\' constructor) pairs FNDA with FN by order', () => {
    const r = parseCoverage(['SF:a.js', 'FN:2,constructor', 'FN:8,constructor', 'FNDA:3,constructor', 'FNDA:0,constructor', 'end_of_record'].join('\n'));
    expect([...r.get('a.js')!.calls.values()].map(c => [c.start, c.calls])).toEqual([[2, 3], [8, 0]]);
  });

  it('coverage.py branch descriptions are part of the identity, commas included', () => {
    const r = parseCoverage(['SF:a.py', 'BRDA:17,0,jump to line 18,1', 'BRDA:17,0,jump to line 19,0', "BRDA:49,0,return from function 'f, g',0", 'end_of_record'].join('\n'));
    expect(branchesOn(r.get('a.py')!, 17)).toEqual([1, 0]);
    expect(branchesOn(r.get('a.py')!, 49)).toEqual([0]);
  });

  it('a file repeated inside one report combines per branch, not by adding totals', () => {
    const r = parseCoverage([
      'SF:a.ts', 'BRDA:2,0,0,1', 'BRDA:2,0,1,0', 'end_of_record',
      'SF:a.ts', 'BRDA:2,0,0,1', 'BRDA:2,0,1,1', 'end_of_record',
    ].join('\n'));
    expect(branchesOn(r.get('a.ts')!, 2)).toEqual([1, 1]); // 2/2, not 3/4
  });

  it('Go coverprofile: statements per block, one entry per position, empty blocks included', () => {
    const r = parseCoverage('mode: set\nexample.com/m/pkg/x.go:3.10,5.2 2 1\nexample.com/m/pkg/x.go:5.2,6.3 1 0\nexample.com/m/pkg/x.go:9.15,9.15 0 1\n');
    const f = r.get('example.com/m/pkg/x.go')!;
    expect([...f.statements.values()]).toEqual([{ line: 3, stmts: 2, count: 1 }, { line: 5, stmts: 1, count: 0 }, { line: 9, stmts: 0, count: 1 }]);
    expect(f.calls.size).toBe(0);
    expect(f.lines.size).toBe(0);
  });

  it('Go: an empty branch that never ran does not make a run function read as uncalled', () => {
    // func F(x bool) { if x {} } called with false: cmd/cover gives `{}` its own 0-statement counter.
    const cov = parseCoverage('mode: set\nm/a.go:1.18,2.6 1 1\nm/a.go:2.6,2.8 0 0\n').get('m/a.go');
    expect(functionCrap([fn('F', 1, 3, 2)], cov)[0]).toMatchObject({ basis: 'statements', coverage: 100, crap: 2 });
  });

  it('Go: an empty function reads by its empty block — ran 100, never ran 0', () => {
    const cov = parseCoverage('mode: set\nm/a.go:1.15,1.15 0 1\nm/a.go:2.15,2.15 0 0\n').get('m/a.go');
    expect(functionCrap([fn('Ran', 1, 1, 1), fn('Never', 2, 2, 1)], cov).map(f => [f.qualifiedName, f.coverage]))
      .toEqual([['Ran', 100], ['Never', 0]]);
  });

  it('Go: a block on one line with the condition keeps its own count (no per-line max)', () => {
    // `if x { return 1 }` then `return 0`: condition block ran, the one-line body never did.
    const cov = parseCoverage('mode: set\nm/a.go:2.2,2.10 1 1\nm/a.go:2.10,2.20 1 0\nm/a.go:3.2,3.10 1 1\n').get('m/a.go');
    expect(functionCrap([fn('f', 1, 4, 2)], cov)[0]).toMatchObject({ basis: 'statements', coverage: 66.7 });
  });

  it('matches absolute, relative, package-relative and module paths to project files', () => {
    const r = parseCoverage([
      'SF:/repo/src/a.ts', 'DA:1,1', 'end_of_record',
      'SF:src/b.ts', 'DA:1,1', 'end_of_record',
      'SF:src/c.ts', 'DA:1,1', 'end_of_record', // reported from inside packages/web
      'SF:/elsewhere/z.ts', 'DA:1,1', 'end_of_record',
    ].join('\n'));
    parseCoverage('mode: set\nexample.com/m/pkg/x.go:1.1,1.9 1 1\n', r);
    const m = matchCoverageFiles(r, '/repo', ['src/a.ts', 'src/b.ts', 'packages/web/src/c.ts', 'pkg/x.go']);
    expect([...m.files.keys()].sort()).toEqual(['packages/web/src/c.ts', 'pkg/x.go', 'src/a.ts', 'src/b.ts']);
    expect(m.unmatched).toBe(1); // /elsewhere/z.ts
    expect(m.ambiguous).toEqual([]);
  });

  it('Go: a module rooted in a subdirectory matches by shared trailing segments', () => {
    const r = parseCoverage('mode: set\nexample.com/m/pkg/x.go:1.1,1.9 1 1\nexample.com/m/internal/db/q.go:1.1,1.9 1 0\n');
    const m = matchCoverageFiles(r, '/repo', ['services/api/pkg/x.go', 'services/api/internal/db/q.go', 'tools/pkg/y.go']);
    expect([...m.files.keys()].sort()).toEqual(['services/api/internal/db/q.go', 'services/api/pkg/x.go']);
  });

  it('Rust / CI: absolute paths need the whole project path; dependency stores are external', () => {
    const r = parseCoverage([
      'SF:/repo/src/lib.rs', 'DA:1,1', 'end_of_record',
      'SF:/home/runner/work/app/app/src/main.rs', 'DA:1,1', 'end_of_record',            // CI checkout
      'SF:/Users/x/.cargo/registry/src/index/serde-1.0/src/lib.rs', 'DA:1,1', 'end_of_record',
      'SF:/opt/other/lib/src/util.rs', 'DA:1,1', 'end_of_record',                       // shares src/util.rs? no: needs crates/core/src/util.rs
    ].join('\n'));
    const m = matchCoverageFiles(r, '/repo', ['src/lib.rs', 'src/main.rs', 'crates/core/src/util.rs']);
    expect([...m.files.keys()].sort()).toEqual(['src/lib.rs', 'src/main.rs']);
    expect(m).toMatchObject({ external: 1, unmatched: 1, ambiguous: [] });
  });

  it('Python: site-packages is external', () => {
    const r = parseCoverage(['SF:/venv/lib/python3.12/site-packages/requests/api.py', 'DA:1,1', 'end_of_record'].join('\n'));
    expect(matchCoverageFiles(r, '/repo', ['requests/api.py'])).toMatchObject({ external: 1, unmatched: 0 });
  });

  it('drops a short path that ends several project files instead of guessing', () => {
    const r = parseCoverage(['SF:src/index.ts', 'DA:1,1', 'end_of_record'].join('\n'));
    const m = matchCoverageFiles(r, '/repo', ['packages/web/src/index.ts', 'packages/api/src/index.ts']);
    expect(m.files.size).toBe(0);
    expect(m.ambiguous).toEqual(['src/index.ts']);
  });

  it('merges two reports of one file record by record, keeping the highest count', () => {
    const a = parseCoverage(['SF:a.ts', 'FN:1,f', 'FNDA:0,f', 'DA:1,0', 'DA:2,3', 'BRDA:2,0,0,1', 'BRDA:2,0,1,0', 'end_of_record'].join('\n')).get('a.ts')!;
    const b = parseCoverage(['SF:a.ts', 'FN:1,f', 'FNDA:4,f', 'DA:1,2', 'BRDA:2,0,0,0', 'BRDA:2,0,1,1', 'end_of_record'].join('\n')).get('a.ts')!;
    mergeFileCoverage(a, b);
    expect([...a.lines]).toEqual([[1, 2], [2, 3]]);
    expect(branchesOn(a, 2)).toEqual([1, 1]);
    expect([...a.calls.values()]).toEqual([{ start: 1, end: 1, calls: 4 }]);
  });
});

describe('per-function CRAP', () => {
  it('the formula: complex and untested is dangerous, complex and tested is not', () => {
    expect(crapScore(10, 1)).toBe(10);
    expect(crapScore(10, 0)).toBe(110);
    expect(crapScore(2, 0)).toBe(6);
  });

  it('uses branch records when the function has any, lines otherwise; nested lines are the inner function\'s', () => {
    const cov = parseCoverage([
      'SF:a.ts',
      'DA:2,1', 'DA:3,0', 'DA:4,1', 'BRDA:2,0,0,1', 'BRDA:2,0,1,0', // outer: branches 1/2
      'DA:6,1', 'DA:7,1', 'DA:8,0', 'DA:9,0',                          // inner (6-9): body lines 7-9 → 1/3
      'end_of_record',
    ].join('\n')).get('a.ts');
    const out = functionCrap([fn('outer', 1, 10, 4), fn('outer.inner', 6, 9, 1), fn('untouched', 12, 14, 3)], cov);
    expect(out.map(f => [f.qualifiedName, f.basis, f.coverage, f.crap])).toEqual([
      ['outer', 'branches', 50, 6],   // 16 × 0.125 + 4
      ['outer.inner', 'lines', 33.3, 1.3],
      ['untouched', null, null, null],
    ]);
  });

  it('an untested function scores 0%: its declaration line ran at load time, not in a test', () => {
    const cov = parseCoverage(['SF:a.ts', 'DA:1,1', 'DA:2,0', 'DA:3,0', 'DA:5,1', 'end_of_record'].join('\n')).get('a.ts');
    const out = functionCrap([fn('untested', 1, 4, 3), fn('oneLiner', 5, 5, 1)], cov);
    expect(out.map(f => [f.qualifiedName, f.coverage, f.crap])).toEqual([['untested', 0, 12], ['oneLiner', 100, 1]]);
  });

  it('decorator lines run at import, not in a test: only lines after the declaration count', () => {
    // @route (1) / def handler (2) / body (3-4); import ran lines 1-2 only.
    const cov = parseCoverage(['SF:a.py', 'DA:1,1', 'DA:2,1', 'DA:3,0', 'DA:4,0', 'end_of_record'].join('\n')).get('a.py');
    expect(functionCrap([fn('handler', 1, 4, 2, 2)], cov)[0]).toMatchObject({ coverage: 0, basis: 'lines', crap: 6 });
  });

  it('a function recorded as never called scores 0%, even a one-liner its definition line "ran"', () => {
    const cov = parseCoverage(['SF:a.ts', 'FN:1,one', 'FNDA:0,one', 'DA:1,1', 'FN:2,two', 'FNDA:3,two', 'DA:2,3', 'end_of_record'].join('\n')).get('a.ts');
    expect(functionCrap([fn('one', 1, 1, 2), fn('two', 2, 2, 1)], cov).map(f => [f.qualifiedName, f.basis, f.coverage, f.crap]))
      .toEqual([['one', 'calls', 0, 6], ['two', 'lines', 100, 1]]);
  });

  it('a function record belongs to the smallest function holding its whole range', () => {
    // logged (1-5) wraps wrapper (2-4); coverage.py records logged as 3..5, wrapper as 4..4.
    const cov = parseCoverage(['SF:a.py', 'FN:3,5,logged', 'FNDA:1,logged', 'FN:4,4,logged.wrapper', 'FNDA:0,logged.wrapper', 'end_of_record'].join('\n')).get('a.py');
    const out = functionCrap([fn('logged', 1, 5, 1), fn('logged.wrapper', 2, 4, 1, 3)], cov);
    expect(out.map(f => [f.qualifiedName, f.basis, f.coverage])).toEqual([['logged', 'calls', 100], ['logged.wrapper', 'calls', 0]]);
  });

  it('Rust: mangled names still pair, an uncalled function is 0', () => {
    const cov = parseCoverage(['SF:src/lib.rs', 'FN:3,_RNvCs1_3app3add', 'FNDA:0,_RNvCs1_3app3add', 'DA:3,0', 'DA:4,0', 'end_of_record'].join('\n')).get('src/lib.rs');
    expect(functionCrap([fn('add', 3, 5, 2)], cov)[0]).toMatchObject({ basis: 'calls', coverage: 0, crap: 6 });
  });

  it('a called function with nothing in its body to measure (empty) scores 100% by its call record', () => {
    const cov = parseCoverage(['SF:a.ts', 'FN:1,noop', 'FNDA:1,noop', 'end_of_record'].join('\n')).get('a.ts');
    expect(functionCrap([fn('noop', 1, 2, 1)], cov)[0]).toMatchObject({ basis: 'calls', coverage: 100, crap: 1 });
  });

  it('no report → complexity only', () => {
    expect(functionCrap([fn('f', 1, 3, 2)], undefined)).toEqual([
      { qualifiedName: 'f', startLine: 1, endLine: 3, declLine: 1, complexity: 2, coverage: null, basis: null, crap: null },
    ]);
  });
});

describe('declaration-line branches', () => {
  it('count only when the index says the body starts there (V8 puts the entry block there too)', () => {
    // isX: 1-2, body on line 1; block: 4-6, body on line 5. Each line 1 / 4 carries V8's entry block (taken).
    const cov = parseCoverage([
      'SF:a.ts', 'FN:1,isX', 'FNDA:2,isX', 'FN:4,block', 'FNDA:1,block',
      'BRDA:1,0,0,2', 'BRDA:1,1,0,2', 'BRDA:1,1,1,0', 'DA:1,1', 'DA:2,0',
      'BRDA:4,2,0,1', 'DA:4,1', 'DA:5,1', 'end_of_record',
    ].join('\n')).get('a.ts');
    const out = functionCrap([{ ...fn('isX', 1, 2, 2), bodyLine: 1 }, { ...fn('block', 4, 6, 1), bodyLine: 5 }], cov);
    expect(out.map(f => [f.qualifiedName, f.basis, f.coverage])).toEqual([
      ['isX', 'branches', 66.7],   // entry + `&&` left taken, right never: 2/3, not "line 2 only"
      ['block', 'lines', 100],     // entry block on line 4 ignored
    ]);
  });
});
