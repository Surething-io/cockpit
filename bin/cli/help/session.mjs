/** Help for `cockpit session` — rendered by ../help.mjs. */

const CWD_OTHER = ['--cwd DIR', 'only needed when the id lives in more than one project'];
const BRIEF = [
  ['--brief FILE', 'the message from a file; `--brief -` reads stdin (kept in a temp file)'],
  ['--prompt TEXT', 'the message inline'],
];

/** The engines `delegate` accepts — held to DELEGATION_ENGINES by cli-help-is-per-verb ⑥. */
export const ENGINES = ['claude', 'codex', 'deepseek', 'kimi', 'glm', 'ark', 'bailian', 'ollama', 'grok', 'agy'];

export const notes = [
  `Engines: ${ENGINES.join(' ')}. Inside a Cockpit agent`,
  'run --engine defaults to that run\'s engine; elsewhere `delegate` requires it.',
];

export const exit = 'Exit: 0 ok · 1 no search hits · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  delegate: {
    args: '--engine E [--cwd DIR] [--model M] [--title T] (--brief FILE|- | --prompt TEXT)',
    about: ['Starts the session and returns at once; follow it with `<id> wait` / `<id> status`.'],
    flags: [
      ['--engine E', 'which engine runs it (see the engine list in `cockpit session --help`)'],
      ['--cwd DIR', 'the project to run in (default: this Cockpit session\'s directory, else the current one)'],
      ['--model M', 'model, for engines that take one'],
      ['--title T', 'the title shown in Cockpit'],
      ...BRIEF,
    ],
    output: 'a receipt: the session id, its link, and the commands to follow it',
    examples: ['session delegate --engine codex --title "Fix the flaky test" --brief brief.md'],
  },
  search: {
    args: '<keyword>… [--cwd DIR] [--since DATE] [--limit N=10] [--offset N] [--long]',
    about: ['Every past session\'s prompts and replies, one line per session, best match first.'],
    flags: [
      ['--cwd DIR', 'only sessions of this project'],
      ['--since DATE', 'only sessions active since DATE (ISO date, e.g. 2026-12-01)'],
      ['--limit N', 'sessions per page (default 10, max 30)'],
      ['--offset N', 'skip the best N (the next page; stderr prints the command)'],
      ['--long', 'every matching snippet, with links'],
    ],
    output: 'stderr: `# 1-10 of N sessions — rest: <command>`; stdout: one line per session',
    examples: ['session search "rate limit" --since 2026-12-01'],
  },
  read: {
    args: '[--turns N=10] [--before TURN] [--all]',
    about: ['Its conversation, newest turns last: prompts, replies, one line per tool call.'],
    flags: [
      ['--turns N', 'how many turns (default 10)'],
      ['--before TURN', 'the turns before this one (stderr names it for the earlier page)'],
      ['--all', 'the whole conversation'],
      CWD_OTHER,
    ],
    output: 'the turns as text (--json: the messages as Cockpit holds them)',
    examples: ['session <id> read --turns 3'],
  },
  status: {
    args: '[--full] [--input ID]',
    flags: [
      ['--full', 'the whole last reply, not its first lines'],
      ['--input ID', 'the message a `send` returned, not whatever the session last did'],
      CWD_OTHER,
    ],
    about: [
      'running · done (the last turn finished normally) · failed (the engine recorded an error) ·',
      'incomplete (stopped, interrupted or never finished; it can be opened and continued).',
    ],
    output: 'the status, the last reply (cut, with a note, unless --full) and a link',
    examples: ['session <id> status --input <input-id>'],
  },
  wait: {
    args: '[--input ID] [--budget SEC=540] [--full]',
    about: [
      'Returns on the first status that is not running, or after --budget seconds. A session often',
      'outlasts one tool call, so size --budget to yours: if your shell can run a command in the',
      'background and notify you, run it there once with --budget 3600; otherwise about 10% under',
      'its timeout (540 for 600 s). Ending with "running" is the normal path: run the same wait',
      'again. `retrying` lines on stderr are a failed status call, never an outcome.',
    ],
    flags: [
      ['--budget SEC', 'at most this long (default 540, under most tool-call limits)'],
      ['--input ID', 'wait for the message a `send` returned'],
      ['--full', 'the whole last reply'],
      CWD_OTHER,
    ],
    output: 'as `status`: status, project, link and the last reply (cut, with a note, unless --full)',
    exit: 'Exit: 0 not running any more, or budget spent ("running") · 2 wrong id · 3 server unreachable',
    examples: ['session <id> wait --input <input-id> --budget 540'],
  },
  stop: {
    args: '',
    about: ['Stops its running turn; the session stays and can be continued with `send`.'],
    flags: [CWD_OTHER],
    output: 'one line',
  },
  send: {
    args: '(--brief FILE|- | --prompt TEXT) [--title T]',
    about: ['One more message into an existing session. It keeps its own engine; a busy session',
      'takes the message when it gets there.'],
    flags: [...BRIEF, ['--title T', 'rename it'], CWD_OTHER],
    output: 'a receipt with the input id to pass to `wait --input`',
    examples: ['session <id> send --prompt "Also cover the error path"'],
  },
};
