/** Help for `cockpit task` — rendered by ../help.mjs. */

const WHEN = [
  ['--in 10m', 'once, after a delay (m, h, d; a bare number is minutes)'],
  ['--every 30m', 'repeatedly; with --active 09:00-18:00 and --start ISO-time'],
  ['--cron "0 9 * * *"', 'on a cron schedule'],
  ['--timezone ZONE', 'cron only: IANA name (e.g. Asia/Shanghai) or local for server time'],
];
const WHAT = [
  ['--prompt TEXT', 'what to send'],
  ['--file PATH', 'send this file\'s text (read when the task fires)'],
];
const WHO = [
  ['--session ID', 'continue this session (its project and engine come with it)'],
  ['--engine E', 'engine for a task with a session of its own (required then)'],
  ['--model M', 'model, for engines that take one'],
  ['--cwd DIR', 'project (default: $COCKPIT_CWD, else the current directory)'],
];

export const notes = ['Task ids are printed by `list` and `add`.'];
export const exit = 'Exit: 0 ok · 1 no tasks · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--cwd DIR] [--long]',
    flags: [['--cwd DIR', 'only this project\'s tasks'], ['--long', 'the prompt and schedule in full']],
    output: 'stderr: `# N tasks …`; stdout: one line per task: id, schedule, state, prompt',
  },
  add: {
    args: '(--in D | --every D | --cron EXPR [--timezone ZONE]) (--prompt TEXT | --file PATH) [--session ID | --engine E] [--model M] [--cwd DIR]',
    flags: [...WHEN, ...WHAT, ...WHO],
    output: 'the new task\'s id and when it fires next',
    examples: ['task add --every 1d --active 09:00-10:00 --prompt "Summarise yesterday\'s CI failures" --engine claude'],
  },
  pause: { args: '', output: 'one line' },
  resume: { args: '', output: 'one line' },
  run: { args: '', about: ['Fires it now; the schedule is unchanged.'], output: 'one line' },
  edit: {
    examples: ['task task-1-probe edit --cron "30 16 * * 1-5" --timezone Asia/Shanghai'],
    args: '[WHEN] [WHAT] [--session ID | --engine E] [--model M]',
    about: ['Changes only what you pass.'],
    flags: [...WHEN, ...WHAT, ...WHO.slice(0, 3)],
    output: 'the task as it is now',
  },
  read: { args: '', about: ['Clears its unread mark on the board.'], output: 'one line' },
  rm: { args: '', output: 'one line' },
};
