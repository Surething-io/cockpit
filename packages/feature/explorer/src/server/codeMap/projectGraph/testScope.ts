/**
 * One test-file policy for every cg query.
 *
 * Which files count as tests is a classification, not a per-endpoint switch:
 * the naming conventions in `testFiles.ts`, overridden per query by `test` /
 * `notTest` globs. Filtering endpoints drop tests by default
 * (`excludeTests=true`) and say how many they dropped in `filtered`;
 * `explainTests=true` lists each dropped path with the rule that matched, so an
 * agent can spot a misclassification and correct it with `notTest`. `affected`
 * uses the same classification to decide which reachable files are tests.
 *
 * Parameters (query string; repeatable globs are POSIX, rooted at cwd):
 *   excludeTests=true|false|1|0   default true
 *   test=<glob>                   also a test (repeatable)
 *   notTest=<glob>                never a test; wins over `test` (repeatable)
 *   explainTests=true|false|1|0   default false
 */
import path from 'node:path';
import { ValidationError } from '@cockpit/effect-core';
import { relativeQueryPath } from './queryFilters';
import { testFileRule } from './testFiles';

export interface TestClassifier {
  test: readonly string[];
  notTest: readonly string[];
}

export interface TestScopeOptions extends TestClassifier {
  excludeTests: boolean;
  explainTests: boolean;
}

/** `filtered` in every filtering response. `testFiles` only with explainTests. */
export interface FilteredTests {
  tests: number;
  testFiles?: Array<{ filePath: string; rule: string }>;
}

export interface TestScope {
  /** Classification only; records nothing. */
  isTest(filePath: string): boolean;
  /** True when the query drops this file as a test; each dropped path is counted once. */
  skip(filePath: string): boolean;
  filtered(): FilteredTests;
}

export const DEFAULT_TEST_SCOPE: TestScopeOptions = { excludeTests: true, explainTests: false, test: [], notTest: [] };

/** Strict boolean shared by every cg flag, from a query string or a JSON body:
 *  true / false / 1 / 0 (as strings, or as JSON booleans and numbers). Only an
 *  absent value (`undefined`: a missing JSON field) takes the default; any other
 *  value — JSON null and `""` included — is a 400. */
export function parseBoolValue(raw: unknown, field: string, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  if (raw === true || raw === 1 || raw === 'true' || raw === '1') return true;
  if (raw === false || raw === 0 || raw === 'false' || raw === '0') return false;
  throw new ValidationError({ field, reason: 'Expected true, false, 1 or 0' });
}

/** Query-string adapter: a parameter that is not passed at all is absent. */
export function parseBoolParam(params: URLSearchParams, field: string, fallback: boolean): boolean {
  return parseBoolValue(params.get(field) ?? undefined, field, fallback);
}

function globs(values: readonly unknown[], field: string): string[] {
  return values.map(value => {
    if (typeof value !== 'string' || !value || value.startsWith('!')) {
      throw new ValidationError({ field, reason: 'Expected a non-empty positive project-relative glob' });
    }
    return relativeQueryPath(value, field);
  });
}

/** The classifier alone, for queries that pick tests rather than drop them (`affected`). */
export function parseTestClassifier(params: URLSearchParams): TestClassifier {
  return { test: globs(params.getAll('test'), 'test'), notTest: globs(params.getAll('notTest'), 'notTest') };
}

export function parseTestScope(params: URLSearchParams): TestScopeOptions {
  return {
    excludeTests: parseBoolParam(params, 'excludeTests', true),
    explainTests: parseBoolParam(params, 'explainTests', false),
    ...parseTestClassifier(params),
  };
}

/** The classifier part from a JSON body (`affected` POST): `test` / `notTest` string arrays. */
export function parseTestClassifierBody(body: Record<string, unknown>): TestClassifier {
  const list = (field: 'test' | 'notTest') => {
    const v = body[field];
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new ValidationError({ field, reason: 'Expected an array of globs' });
    return globs(v, field);
  };
  return { test: list('test'), notTest: list('notTest') };
}

/** Why `filePath` is a test under this classifier, or null when it is not. */
export function testRule(filePath: string, classifier: TestClassifier): string | null {
  if (classifier.notTest.some(g => path.posix.matchesGlob(filePath, g))) return null;
  const forced = classifier.test.find(g => path.posix.matchesGlob(filePath, g));
  return forced ? `test ${forced}` : testFileRule(filePath);
}

export function createTestScope(options: TestScopeOptions = DEFAULT_TEST_SCOPE): TestScope {
  const dropped = new Map<string, string>();
  return {
    isTest: filePath => testRule(filePath, options) !== null,
    skip(filePath) {
      if (!options.excludeTests) return false;
      if (dropped.has(filePath)) return true;
      const rule = testRule(filePath, options);
      if (rule !== null) dropped.set(filePath, rule);
      return rule !== null;
    },
    filtered() {
      const out: FilteredTests = { tests: dropped.size };
      if (options.explainTests) {
        out.testFiles = [...dropped].map(([filePath, rule]) => ({ filePath, rule }))
          .sort((a, b) => a.filePath.localeCompare(b.filePath));
      }
      return out;
    },
  };
}

/** One line for markdown / plain outputs; null when nothing was dropped. */
export function filteredTestsNote(f: FilteredTests): string | null {
  if (!f.tests) return null;
  return `${f.tests} test file${f.tests === 1 ? '' : 's'} left out (excludeTests=false keeps them, explainTests=true lists them, notTest=<glob> reclassifies).`;
}
