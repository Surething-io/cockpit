/**
 * Which calls the aggregate view drops, and why.
 *
 * Two contracts: the command recogniser must catch the git commands that
 * replace the working tree (however they are spelled) and nothing that merely
 * records or undoes this turn's own work; and the cut must start after the
 * last shift, drop trailing shifts, never eat the whole list, and leave a
 * lone call be.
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
    expect(baselineCut([SMALL, SMALL, SMALL])).toEqual({ skip: 0, end: 3, shifts: [] });
  });

  it('skips a leading branch switch', () => {
    expect(baselineCut([CHECKOUT, SMALL, SMALL])).toEqual({ skip: 1, end: 3, shifts: [0] });
  });

  it('skips a run of them', () => {
    expect(baselineCut([CHECKOUT, REBASE, SMALL])).toEqual({ skip: 2, end: 3, shifts: [0, 1] });
  });

  it('catches a small rebase, whatever its size', () => {
    // The reported case: a 14-file rebase. Size plays no part.
    expect(baselineCut([cmd('git rebase main'), SMALL])).toEqual({ skip: 1, end: 2, shifts: [0] });
  });

  it('never reads a wide call as a shift by size', () => {
    // A formatter / codemod run touching hundreds of files is authored work.
    const WIDE = cmd('npx prettier --write .', 400);
    expect(baselineCut([WIDE, SMALL])).toEqual({ skip: 0, end: 2, shifts: [] });
    expect(baselineCut([{ files: new Array(400).fill(null) } as BaselineCall, SMALL])).toEqual({ skip: 0, end: 2, shifts: [] });
  });

  it('cuts after a mid-range shift, hiding only the shift itself', () => {
    // Work before the rebase is real, so it stays in the list; the NET diff
    // just cannot start before the baseline moved.
    expect(baselineCut([SMALL, SMALL, REBASE, SMALL])).toEqual({ skip: 3, end: 4, shifts: [2] });
  });

  it('cuts after the LAST shift when there are several', () => {
    expect(baselineCut([REBASE, SMALL, REBASE, SMALL])).toEqual({ skip: 3, end: 4, shifts: [0, 2] });
  });

  it('drops a trailing shift: commit, then rebase', () => {
    // The reported case: "commit & rebase & new pr" — the rebase is the
    // turn's last snapshot and must not bury the commit in the aggregate.
    const COMMIT = cmd('git add -A && git commit -m "x; y && z"', 1);
    const FETCH_REBASE = cmd('git fetch -q origin main && echo "ahead: $(git log --oneline HEAD..origin/main | wc -l)" && git rebase origin/main 2>&1 | tail -2', 90);
    expect(baselineCut([COMMIT, FETCH_REBASE])).toEqual({ skip: 0, end: 1, shifts: [1] });
  });

  it('drops a trailing run and still cuts after an inner shift', () => {
    expect(baselineCut([SMALL, REBASE, SMALL, REBASE, CHECKOUT])).toEqual({ skip: 2, end: 3, shifts: [1, 3, 4] });
  });

  it('hides a turn that is nothing but shifts, the lone-snapshot case included', () => {
    // Review: a parallel `rg` + `git switch` can leave ONE snapshot, and it is
    // the shift; keeping it shown would put the incoming branch on screen.
    expect(baselineCut([REBASE, REBASE, REBASE])).toEqual({ skip: 3, end: 3, shifts: [0, 1, 2] });
    expect(baselineCut([REBASE])).toEqual({ skip: 1, end: 1, shifts: [0] });
  });

  it('never skips a lone authored call', () => {
    expect(baselineCut([SMALL])).toEqual({ skip: 0, end: 1, shifts: [] });
  });

  it('trusts the observed verdict over the command, both ways', () => {
    // The original report: a read-only rg whose snapshot took in a sibling's
    // switch — the command says nothing, the HEAD mark says shift.
    const RG_TOOK_SWITCH: BaselineCall = { command: "/bin/zsh -lc 'rg -n foo'", shift: true };
    // A heredoc that merely WRITES "git rebase" into a file: the command
    // fallback would misread it, the observed verdict does not.
    const DOC_WRITE: BaselineCall = { command: 'cat > a.md <<EOF\ngit rebase main\nEOF', shift: false };
    expect(baselineCut([RG_TOOK_SWITCH, SMALL])).toEqual({ skip: 1, end: 2, shifts: [0] });
    expect(baselineCut([DOC_WRITE, SMALL])).toEqual({ skip: 0, end: 2, shifts: [] });
    // Unknown verdict (older snapshot): the command decides.
    expect(baselineCut([{ ...REBASE, shift: null }, SMALL])).toEqual({ skip: 1, end: 2, shifts: [0] });
  });

  it('handles an empty list and calls with no command', () => {
    expect(baselineCut([])).toEqual({ skip: 0, end: 0, shifts: [] });
    expect(baselineCut([{}, {}])).toEqual({ skip: 0, end: 2, shifts: [] });
  });

  it('spans exactly the authored run after the last shift', () => {
    // Property over every list of up to 6 calls drawn from {authored, shift}.
    for (let n = 1; n <= 6; n++) {
      for (let mask = 0; mask < 1 << n; mask++) {
        const calls = Array.from({ length: n }, (_, i) => ((mask >> i) & 1 ? REBASE : SMALL));
        const { skip, end, shifts } = baselineCut(calls);
        const span = calls.slice(skip, end);
        const anyAuthored = calls.includes(SMALL);
        // Some authored call → a non-empty all-authored span; none → nothing.
        if (anyAuthored) {
          expect(skip).toBeLessThan(end);
          expect(span.every((c) => c === SMALL)).toBe(true);
        } else {
          expect(span).toHaveLength(0);
          expect(shifts).toHaveLength(n);
        }
        // Every call outside the span is either a hidden shift or authored
        // work before an inner shift; every hidden call is a shift outside it.
        for (const i of shifts) {
          expect(calls[i]).toBe(REBASE);
          expect(i < skip || i >= end).toBe(true);
        }
      }
    }
  });
});
