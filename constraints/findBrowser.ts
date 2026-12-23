/**
 * The browser of every test that needs a real one; null when this machine has none, and the
 * suite is then skipped. One lookup for all: with five, a suite ran or was silently skipped
 * depending on which places its own list named.
 *
 * CHROME_PATH (or CHROME_BIN) names one, and must exist: a typo there is an error, not a skip.
 * Otherwise an installed Chrome or Chromium, else Playwright's download. That one lives under
 * the real home, which os.homedir() does not give here: tests run with a HOME of their own
 * (isolatedHome.setup.ts). userInfo() asks the system instead.
 */
import { existsSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const INSTALLED = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
const PLAYWRIGHT_CACHES = ['Library/Caches/ms-playwright', '.cache/ms-playwright'];
const HEADLESS_SHELLS = ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64', 'chrome-linux'];

/** Playwright's headless Chromium under `home`, newest first. */
function playwrightBrowsers(home: string): string[] {
  return PLAYWRIGHT_CACHES.map((cache) => join(home, cache)).filter((cache) => existsSync(cache)).flatMap((cache) =>
    readdirSync(cache).filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
      .flatMap((name) => HEADLESS_SHELLS.map((shell) => join(cache, name, shell, 'chrome-headless-shell'))));
}

export function findBrowser({ env = process.env, installed = INSTALLED, home = userInfo().homedir }: {
  env?: Record<string, string | undefined>; installed?: string[]; home?: string;
} = {}): string | null {
  const named = env.CHROME_PATH || env.CHROME_BIN;
  if (named && !existsSync(named)) throw new Error(`No browser at ${named} (CHROME_PATH / CHROME_BIN)`);
  return named || [...installed, ...playwrightBrowsers(home)].find((path) => existsSync(path)) || null;
}
