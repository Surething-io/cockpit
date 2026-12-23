/**
 * Constraint: TestsFindABrowserOneWay (invariant, L3).
 *
 * A test that needs a real browser gets it from constraints/findBrowser.ts.
 *
 * Why: five tests had five lookups. When every test file got a HOME of its own, the one that
 * knew Playwright's download looked for it in the empty home and was skipped, silently, on
 * machines without an installed Chrome.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ROOT } from './cliHarness';
import { findBrowser } from './findBrowser';

const dir = mkdtempSync(join(tmpdir(), 'find-browser-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (path: string) => { const at = join(dir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, ''); return at; };

describe('TestsFindABrowserOneWay', () => {
  it('no test looks for a browser itself', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.test.ts', '*.test.tsx', '*.test.mjs'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n').filter((f) => f && f !== 'constraints/tests-find-a-browser-one-way.test.ts');
    const read = (f: string) => { try { return readFileSync(join(ROOT, f), 'utf8'); } catch { return ''; } }; // deleted, not committed yet
    const offenders = files.filter((f) => /env\.CHROME_(PATH|BIN)|ms-playwright|\/usr\/bin\/(google-chrome|chromium)/.test(read(f)));
    expect(offenders).toEqual([]);
    expect(files.filter((f) => read(f).includes('findBrowser(')).length).toBeGreaterThanOrEqual(5);
  });

  it('looks for the download in the real home, not in the one tests are given', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
    const old = file('home/.cache/ms-playwright/chromium_headless_shell-999/chrome-linux/chrome-headless-shell');
    const latest = file('home/.cache/ms-playwright/chromium_headless_shell-1200/chrome-linux/chrome-headless-shell');
    const home = join(dir, 'home');
    expect(findBrowser({ env: {}, installed: [], home })).toBe(latest);
    expect(findBrowser({ env: {}, installed: [old], home })).toBe(old);
    expect(findBrowser({ env: {}, installed: [], home: join(dir, 'none') })).toBeNull();
  });

  it('takes the one it is told, by either name, and says so when it is not there', () => {
    const named = file('named');
    expect(findBrowser({ env: { CHROME_PATH: named } })).toBe(named);
    expect(findBrowser({ env: { CHROME_BIN: named } })).toBe(named);
    expect(() => findBrowser({ env: { CHROME_PATH: join(dir, 'typo') } })).toThrow('No browser at');
  });
});
