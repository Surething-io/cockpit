/** `npm install` in a checkout turns on .githooks/. Leaves a hooks path the developer chose alone. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

if (existsSync('.git') && !process.env.CI) {
  let current = '';
  try { current = git('config', 'core.hooksPath'); } catch { /* not set */ }
  try {
    if (!current) git('config', 'core.hooksPath', '.githooks');
    else if (current !== '.githooks') console.warn(`core.hooksPath is ${current}: .githooks/pre-push is not enabled.`);
  } catch (error) {
    console.warn(`Could not enable .githooks: ${error.message}`);
  }
}
