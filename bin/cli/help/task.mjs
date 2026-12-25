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
const HISTORY = ['--no-history', 'each run is sent without the session\'s earlier turns (the session\'s "No history context" toggle)'];

const FINISHED = 'A finished task (state done) has no schedule to pause or resume: refused with exit 2. Give it a new one with `edit --in / --every / --cron`.';

export const notes = [
  'Task ids are printed by `list` and `add`.',
  'A run that comes due while its session is busy waits in that session\'s queue (state queued) and starts when the turns before it are done.',
];
export const exit = 'Exit: 0 ok · 1 no tasks · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--cwd DIR] [--long]',
    flags: [['--cwd DIR', 'only this project\'s tasks'], ['--long', 'the prompt and schedule in full']],
    output: 'stderr: `# N tasks …`; stdout: one line per task: id, schedule, state, prompt',
  },
  add: {
    args: '(--in D | --every D | --cron EXPR [--timezone ZONE]) (--prompt TEXT | --file PATH) [--session ID | --engine E] [--model M] [--cwd DIR] [--no-history]',
    about: ['A task is one session and one schedule.'],
    flags: [...WHEN, ...WHAT, ...WHO, HISTORY],
    output: 'the new task\'s id and when it fires next',
    examples: [
      'task add --every 1d --active 09:00-10:00 --prompt "Summarise yesterday\'s CI failures" --engine claude',
      'task add --cron "0 9 * * 1-5" --file ./daily-review/TASK.md --cwd ./daily-review --engine codex --no-history',
    ],
  },
  show: {
    args: '',
    about: ['Its settings as `list --long` prints them, then the prompt in full as the next run sends it. Past runs are the turns of its session.'],
    output: 'the task and its prompt; exit 1 when no task has this id',
  },
  pause: { args: '', about: ['A run still queued is taken out of the queue; one that has started goes on.', FINISHED], output: 'one line' },
  resume: { args: '', about: [FINISHED], output: 'one line' },
  run: { args: '', about: ['Fires it now, or queues it when its session is busy; the schedule is unchanged.'], output: 'one line' },
  edit: {
    examples: [
      'task task-1-probe edit --cron "30 16 * * 1-5" --timezone Asia/Shanghai',
      'task task-1-probe edit --session 3f2a9c1e-0000-4000-8000-000000000000',
    ],
    args: '[WHEN] [WHAT] [--no-history | --with-history] [--session ID]',
    about: [
      'Changes only what you pass; the pause state is kept.',
      'A session is where the task\'s runs land; any session can host any number of tasks. Its engine and model are the session\'s (a run uses the model the session records), so they change only by moving the task. The old session and its history stay as they are.',
    ],
    flags: [
      ...WHEN, ...WHAT, HISTORY, ['--with-history', 'each run sees the session\'s earlier turns again'],
      ['--session ID', 'move it onto this existing session; its project, engine and model come with it (--cwd DIR only if the id is in several projects)'],
    ],
    output: 'the task as it is now',
  },
  read: { args: '', about: ['Clears its unread mark on the board.'], output: 'one line' },
  rm: { args: '', output: 'one line' },
};
