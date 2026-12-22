/** Help for `cockpit activity` — rendered by ../help.mjs. */

export const notes = ['Every change made through the cockpit CLI lands here, and on the board.'];
export const exit = 'Exit: 0 ok · 1 nothing recorded · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--limit N=50] [--offset N] [--cwd DIR] [--caller NAME]',
    about: ['Newest first: when, who (--as / COCKPIT_CALLER), which command, in which project, and',
      'where to see it.'],
    flags: [
      ['--limit N', 'at most N entries (after the filters)'],
      ['--offset N', 'skip the newest N (the next page; stderr prints the command)'],
      ['--cwd DIR', 'only changes in this project'],
      ['--caller NAME', 'only changes by this caller'],
    ],
    output: 'stderr: `# 1-50 of N entries — rest: <command>`; stdout: one line per entry',
  },
};
