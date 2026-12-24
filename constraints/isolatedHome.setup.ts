/**
 * Runs before each test file, ahead of its imports (vitest.config.ts#setupFiles):
 * gives the file a home directory and a Cockpit data directory of its own.
 *
 * paths.ts reads both once, when it is first imported. A test that redirects them
 * in `beforeAll` is already too late if any static import reached paths.ts, and it
 * then works on the developer's real sessions — a retention test once deleted there.
 * HOME is redirected as well because it is what paths.ts falls back to when a test
 * deletes COCKPIT_HOME while cleaning up.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { expect, inject } from 'vitest';
import { refuseWindowsFileNames } from './windowsFileNames';

const home = mkdtempSync(join(inject('testHomes'), 'home-'));
process.env.HOME = home;
process.env.USERPROFILE = home; // what os.homedir() reads on Windows
process.env.COCKPIT_HOME = join(home, '.cockpit');
mkdirSync(process.env.COCKPIT_HOME);

// Tests about names only POSIX allows. Each skips itself on Windows.
const POSIX_NAMES = [
  'G — git output is read without quoting',
  'preserves newlines in Git paths on supported filesystems',
];
refuseWindowsFileNames(() => POSIX_NAMES.some((test) => expect.getState().currentTestName?.includes(test)));
