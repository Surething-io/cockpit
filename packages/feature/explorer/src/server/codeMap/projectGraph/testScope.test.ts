import { describe, expect, it } from 'vitest';
import { createTestScope, filteredTestsNote, parseTestClassifierBody, parseTestScope, testRule } from './testScope';

const params = (q: string) => new URLSearchParams(q);

describe('test scope', () => {
  it('defaults to dropping tests without explanations', () => {
    expect(parseTestScope(params(''))).toEqual({ excludeTests: true, explainTests: false, test: [], notTest: [] });
    expect(parseTestScope(params('excludeTests=0&explainTests=1&test=a/**&test=b/**&notTest=./c/**')))
      .toEqual({ excludeTests: false, explainTests: true, test: ['a/**', 'b/**'], notTest: ['c/**'] });
  });

  it('rejects loose booleans and unusable globs', () => {
    for (const q of ['excludeTests=yes', 'explainTests=maybe', 'excludeTests=', 'explainTests=', 'test=', 'test=!a/**', 'notTest=../x', 'notTest=/abs/**']) {
      expect(() => parseTestScope(params(q)), q).toThrow();
    }
    expect(() => parseTestClassifierBody({ test: 'a/**' })).toThrow();
    expect(parseTestClassifierBody({ notTest: ['src/app/**'] })).toEqual({ test: [], notTest: ['src/app/**'] });
  });

  it('classifies with notTest over test over the naming conventions', () => {
    const c = { test: ['fixtures/**'], notTest: ['src/tests/**'] };
    expect(testRule('src/tests/helper.ts', c)).toBeNull();
    expect(testRule('fixtures/data.ts', c)).toBe('test fixtures/**');
    expect(testRule('src/a.spec.ts', c)).toBe('name *.test|spec|e2e.*');
    expect(testRule('src/a.ts', c)).toBeNull();
    expect(testRule('fixtures/x.ts', { test: ['fixtures/**'], notTest: ['fixtures/**'] })).toBeNull();
  });

  it('counts each dropped file once and explains on request', () => {
    const scope = createTestScope({ excludeTests: true, explainTests: true, test: [], notTest: [] });
    expect([scope.skip('b/__tests__/x.ts'), scope.skip('b/__tests__/x.ts'), scope.skip('a/y.test.ts'), scope.skip('a/y.ts')])
      .toEqual([true, true, true, false]);
    expect(scope.filtered()).toEqual({ tests: 2, testFiles: [
      { filePath: 'a/y.test.ts', rule: 'name *.test|spec|e2e.*' },
      { filePath: 'b/__tests__/x.ts', rule: 'directory __tests__/' },
    ] });
    const keep = createTestScope({ excludeTests: false, explainTests: true, test: [], notTest: [] });
    expect(keep.skip('a/y.test.ts')).toBe(false);
    expect(keep.isTest('a/y.test.ts')).toBe(true);
    expect(keep.filtered()).toEqual({ tests: 0, testFiles: [] });
  });

  it('renders one note only when something was left out', () => {
    expect(filteredTestsNote({ tests: 0 })).toBeNull();
    expect(filteredTestsNote({ tests: 3 })).toMatch(/^3 test files left out/);
  });
});
