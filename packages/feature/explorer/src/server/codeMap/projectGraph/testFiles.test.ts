import { describe, expect, it } from 'vitest';
import { isTestFile } from './testFiles';

describe('isTestFile', () => {
  it('keeps the existing conventions', () => {
    expect(isTestFile('src/a.test.ts')).toBe(true);
    expect(isTestFile('src/__tests__/a.ts')).toBe(true);
    expect(isTestFile('tests/helpers.ts')).toBe(true);
    expect(isTestFile('pkg/test_mod.py')).toBe(true);
    expect(isTestFile('cmd/main_test.go')).toBe(true);
    expect(isTestFile('src/agent-test.ts')).toBe(false);
  });

  it('treats a test/ segment below a Next.js app/ directory as a route, not a test folder', () => {
    expect(isTestFile('src/app/api/agent/test/route.ts')).toBe(false);
    expect(isTestFile('app/tests/page.tsx')).toBe(false);
    expect(isTestFile('apps/web/src/app/(lab)/test/[id]/layout.jsx')).toBe(false);
  });

  it('still treats other files there, __tests__, and test folders above app/ as tests', () => {
    expect(isTestFile('src/app/api/agent/test/helpers.ts')).toBe(true);
    expect(isTestFile('app/tests/conftest.py')).toBe(true);
    expect(isTestFile('src/app/__tests__/page.tsx')).toBe(true);
    expect(isTestFile('tests/fixtures/app/api/route.ts')).toBe(true);
    expect(isTestFile('src/app/api/x/route.test.ts')).toBe(true);
  });
});
