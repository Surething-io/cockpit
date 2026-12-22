const TEST_DIR_RE = /(^|\/)(__tests__|tests?)\//i;

/**
 * Next.js App Router special files: group 1 is everything up to and including
 * the `app/` directory. Below it, a `test/` directory is a URL segment
 * (`app/api/agent/test/route.ts` serves `/api/agent/test`), not a test folder.
 * Only these file names are exempted, so `app/tests/conftest.py` in a Python
 * package is still a test, and so is anything under `__tests__/`.
 */
const NEXT_APP_FILE_RE = /^((?:.*?\/)?app\/)(?:[^/]+\/)*(?:route|page|layout|template|loading|error|global-error|not-found|default)\.[cm]?[jt]sx?$/i;

const NAME_RULES: Array<[RegExp, string]> = [
  [/\.(test|spec|e2e)\.[^/]+$/i, 'name *.test|spec|e2e.*'],
  [/(^|\/)test_[^/]+\.pyi?$/i, 'name test_*.py'],
  [/[^/]+_test\.go$/i, 'name *_test.go'],
];

function testDirectory(filePath: string): string | null {
  const next = filePath.match(NEXT_APP_FILE_RE);
  const scope = next && !/(^|\/)__tests__\//i.test(filePath) ? next[1] : filePath;
  const m = scope.match(TEST_DIR_RE);
  return m ? `directory ${m[2]}/` : null;
}

/**
 * Every convention, as users read it (`cockpit codegraph search --help`, the
 * /cg skill). contracts.test.ts T1 holds the CLI help to this list, so a rule
 * added above shows up there or fails the test.
 */
export const TEST_FILE_CONVENTIONS: readonly string[] = [
  'test/', 'tests/', '__tests__/',
  ...NAME_RULES.map(([, label]) => label.replace(/^name /, '')),
];

/** The naming convention that makes `filePath` a test, or null. Shown to callers
 *  by `explainTests` so they can tell a misclassification from a real test. */
export function testFileRule(filePath: string): string | null {
  return testDirectory(filePath) ?? NAME_RULES.find(([re]) => re.test(filePath))?.[1] ?? null;
}

/** Shared test-file conventions for symbol/search filtering and affected-test queries. */
export function isTestFile(filePath: string): boolean {
  return testFileRule(filePath) !== null;
}
