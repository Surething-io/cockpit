/**
 * Which calls the aggregate view drops, and why.
 *
 * Two contracts: the command recogniser must catch the git commands that
 * replace the working tree (however they are spelled) and nothing that merely
 * records or undoes this turn's own work; and the cut must start after the
 * last shift, never eat the whole list, and leave a lone call be.
 */
import { describe, it, expect } from 'vitest';
import { baselineCut, isBaselineShiftCommand, type BaselineCall } from './baselineShift';

const cmd = (command: string, n = 3): BaselineCall =>
  ({ command, files: new Array(n).fill(null) }) as BaselineCall;

const SMALL = cmd('sed -i s/a/b/ src/a.ts');
const REBASE = cmd('git rebase origin/main');
const CHECKOUT = cmd('git checkout -b x origin/main', 200);

describe('isBaselineShiftCommand', () => {
  it.each([
    'git rebase origin/main',
    'git rebase --continue',
    'git pull',
    'git pull --rebase origin main',
    'git merge feature/x',
    'git switch -c fix',
    'git checkout main',
    'git checkout -b x origin/main',
    'git reset --hard origin/main',
    'git cherry-pick abc123',
    'git stash pop',
    'git am < patch.mbox',
    'gh pr checkout 42',
  ])('recognises %s', (c) => {
    expect(isBaselineShiftCommand(c)).toBe(true);
  });

  it.each([
    'cd repo && git rebase main',
    'git -C ../repo pull',
    'git -c core.editor=true rebase --continue',
    'git --no-pager pull 2>&1 | tail',
    'GIT_EDITOR=true git rebase --continue',
    'sudo git checkout main',
    '/usr/bin/git pull',
    'git status; git pull',
    'npm test || git reset --hard',
    'git fetch\ngit rebase origin/main',
    '(cd sub && git pull)',
  ])('finds it inside a compound command: %s', (c) => {
    expect(isBaselineShiftCommand(c)).toBe(true);
  });

  it.each([
    'git commit -am "wip"',
    'git commit -m "pull && rebase later"',
    'git status',
    'git diff HEAD~1',
    'git log --oneline',
    'git fetch origin',
    'git add -A',
    'git stash',
    'git checkout -- src/a.ts',
    'git checkout HEAD -- src/a.ts',
    'git checkout .',
    'git restore src/a.ts',
    'git reset HEAD src/a.ts',
    'git reset --soft HEAD~1',
    'git merge-base main HEAD',
    'git revert abc123',
    'echo "git pull"',
    'grep -rn "git rebase" docs',
    'npm run build',
    'gh pr view 42',
  ])('leaves %s alone', (c) => {
    expect(isBaselineShiftCommand(c)).toBe(false);
  });
});

describe('baselineCut', () => {
  it('skips nothing when the turn is all authored work', () => {
    expect(baselineCut([SMALL, SMALL, SMALL])).toEqual({ skip: 0, shifts: [] });
  });

  it('skips a leading branch switch', () => {
    expect(baselineCut([CHECKOUT, SMALL, SMALL])).toEqual({ skip: 1, shifts: [0] });
  });

  it('skips a run of them', () => {
    expect(baselineCut([CHECKOUT, REBASE, SMALL])).toEqual({ skip: 2, shifts: [0, 1] });
  });

  it('catches a small rebase, whatever its size', () => {
    // The reported case: a 14-file rebase. Size plays no part.
    expect(baselineCut([cmd('git rebase main'), SMALL])).toEqual({ skip: 1, shifts: [0] });
  });

  it('never reads a wide call as a shift by size', () => {
    // A formatter / codemod run touching hundreds of files is authored work.
    const WIDE = cmd('npx prettier --write .', 400);
    expect(baselineCut([WIDE, SMALL])).toEqual({ skip: 0, shifts: [] });
    expect(baselineCut([{ files: new Array(400).fill(null) } as BaselineCall, SMALL])).toEqual({ skip: 0, shifts: [] });
  });

  it('cuts after a mid-range shift, hiding only the shift itself', () => {
    // Work before the rebase is real, so it stays in the list; the NET diff
    // just cannot start before the baseline moved.
    expect(baselineCut([SMALL, SMALL, REBASE, SMALL])).toEqual({ skip: 3, shifts: [2] });
  });

  it('cuts after the LAST shift when there are several', () => {
    expect(baselineCut([REBASE, SMALL, REBASE, SMALL])).toEqual({ skip: 3, shifts: [0, 2] });
  });

  it('always leaves one call to span', () => {
    expect(baselineCut([REBASE, REBASE, REBASE])).toEqual({ skip: 2, shifts: [0, 1] });
    // A trailing shift is the call kept, not a cut point.
    expect(baselineCut([SMALL, REBASE])).toEqual({ skip: 0, shifts: [] });
  });

  it('never skips a lone call', () => {
    expect(baselineCut([REBASE])).toEqual({ skip: 0, shifts: [] });
  });

  it('handles an empty list and calls with no command', () => {
    expect(baselineCut([])).toEqual({ skip: 0, shifts: [] });
    expect(baselineCut([{}, {}])).toEqual({ skip: 0, shifts: [] });
  });
});
