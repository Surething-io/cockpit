import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkEnv, needsTests, pushedFiles } from './check-push.mjs';

const ZERO = '0'.repeat(40);
/** A git whose diff between two commits is looked up in `diffs`. */
const git = (diffs) => (...args) => {
  if (args[0] === 'rev-parse') return args[1].replace('^{commit}', '');
  if (args[0] === 'merge-base') return 'base';
  const range = args.slice(-2).join('..');
  if (!(range in diffs)) throw new Error(`unknown ${range}`);
  return diffs[range];
};

describe('check before push', () => {
  it('collects what every pushed ref changes', () => {
    const run = git({ 'old..new': 'a.ts\ndocs/x.md', 'base..tag': 'b.ts' });
    expect(pushedFiles([`refs/heads/main new refs/heads/main old`, `refs/tags/v1 tag refs/tags/v1 ${ZERO}`], run)).toEqual(['a.ts', 'docs/x.md', 'b.ts']);
    expect(pushedFiles([`(delete) ${ZERO} refs/heads/gone old`], run)).toEqual([]);
  });

  it('runs everything when it cannot tell what changed', () => {
    const files = pushedFiles(['refs/heads/main new refs/heads/main unfetched'], git({}));
    expect(files).toBeNull();
    expect(needsTests(files)).toBe(true);
  });

  it('skips the tests for exactly the files CI skips', () => {
    expect(needsTests(['docs/a.txt', 'website/src/x.ts', 'skills/qa/SKILL.md'])).toBe(false);
    expect(needsTests(['docs/a.md', 'packages/x.ts'])).toBe(true);
    const ignored = [...readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').matchAll(/^ {6}- "(.+)"$/gm)].map((m) => m[1]);
    expect(new Set(ignored)).toEqual(new Set(['website/**', 'docs/**', '**/*.md']));
  });

  it('does not hand the tests the repository git is pushing', () => {
    expect(checkEnv({ GIT_DIR: '/repo/.git', NODE_ENV: 'production', PATH: '/bin' }, ['GIT_DIR', 'GIT_INDEX_FILE'])).toEqual({ PATH: '/bin' });
  });
});
