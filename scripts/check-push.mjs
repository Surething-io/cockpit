/**
 * What CI would find on any machine, found before the push: lint, types, decision records
 * and the full test suite. Run by .githooks/pre-push, or by hand:
 *
 *   npm run check:push
 *
 * Skip it once with `git push --no-verify`.
 */
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const NONE = /^0+$/;
/** The files ci.yml ignores (paths-ignore): a push of only these runs no CI tests either. */
const IGNORED_BY_CI = /^(website|docs)\/|\.md$/;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * Files the pushed refs change, from the lines git gives a pre-push hook
 * (`<local ref> <local sha> <remote ref> <remote sha>`); null when that cannot be told.
 */
export function pushedFiles(lines, run = git) {
  const files = new Set();
  for (const line of lines) {
    const [, local, , remote] = line.split(' ');
    if (NONE.test(local)) continue; // deleting a ref
    try {
      const commit = run('rev-parse', `${local}^{commit}`);
      // A new branch or tag: everything origin does not have yet.
      const base = NONE.test(remote) ? run('merge-base', commit, 'origin/main') : remote;
      for (const file of run('-c', 'core.quotePath=false', 'diff', '--name-only', base, commit).split('\n')) if (file) files.add(file);
    } catch {
      return null;
    }
  }
  return [...files];
}

export const needsTests = (files) => files === null || files.some((file) => !IGNORED_BY_CI.test(file));

/** The caller's env without what git sets for hooks: with GIT_DIR, the tests' own git commands would act on this repository. */
export function checkEnv(env, gitVariables) {
  const clean = { ...env };
  for (const name of [...gitVariables, 'NODE_ENV', 'TURBOPACK']) delete clean[name];
  return clean;
}

function start(name, command, env) {
  const began = Date.now();
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(command, { shell: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', (error) => { output += error; });
    child.on('close', (code) => {
      console.log(`${code === 0 ? '✓' : '✗'} ${name} (${Math.round((Date.now() - began) / 1000)}s)`);
      resolve({ name, command, code, output });
    });
  });
}

/** Let the deadline-sensitive tests run without competing with lint and tsc. */
export async function runChecks(checks, run, env) {
  const results = await Promise.all(checks.filter(([name]) => name !== 'tests').map(([name, command]) => run(name, command, env)));
  const tests = checks.find(([name]) => name === 'tests');
  if (tests) results.push(await run(...tests, env));
  return results;
}

async function main() {
  const lines = process.argv.includes('--hook') ? readFileSync(0, 'utf8').split('\n').filter(Boolean) : null;
  const files = lines && pushedFiles(lines);
  if (files?.length === 0) return; // only tags or deletions: nothing new to check

  const checks = [['decision records', 'node docs/xdr/check.mjs']];
  if (needsTests(files)) checks.push(['lint', 'npm run lint'], ['types', 'npx tsc --noEmit'], ['tests', 'npm test -- --maxWorkers=50%']);
  console.log(`Checking before push: ${checks.map(([name]) => name).join(', ')}`);
  if (git('status', '--porcelain')) console.log('! Uncommitted changes are part of this check but not of the push.');

  const env = checkEnv(process.env, git('rev-parse', '--local-env-vars').split('\n'));
  const failed = (await runChecks(checks, start, env)).filter(({ code }) => code !== 0);
  for (const { name, command, output } of failed) {
    console.error(`\n── ${name}: ${command}\n${output.trim().split('\n').slice(-80).join('\n')}`);
  }
  if (failed.length) {
    console.error(`\nNot pushed: ${failed.map(({ name }) => name).join(', ')} failed. \`git push --no-verify\` skips this check.`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
