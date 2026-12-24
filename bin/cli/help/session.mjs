/** Help for `cockpit session` — rendered by ../help.mjs. */

const CWD_OTHER = ['--cwd DIR', 'only needed when the id lives in more than one project'];
const BRIEF = [
  ['--brief FILE', 'the message from a file; `--brief -` reads stdin (kept in a temp file)'],
  ['--prompt TEXT', 'the message inline'],
];

/** The engines `delegate` accepts — held to DELEGATION_ENGINES by cli-help-is-per-verb ⑥. */
export const ENGINES = ['claude', 'codex', 'deepseek', 'kimi', 'glm', 'ark', 'bailian', 'ollama', 'grok', 'agy'];

/** Accepted, not shown. */
export const alsoAccepted = [['--poll-ms N', 'test hook: the constraints shorten the wait loop']];

export const notes = [
  `Engines: ${ENGINES.join(' ')}. Inside a Cockpit agent`,
  'run --engine defaults to that run\'s engine; elsewhere `delegate` requires it.',
];

export const exit = 'Exit: 0 ok · 1 nothing listed · 2 usage / rejected · 3 server unreachable';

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
  list: {
    args: '[--status running|unread] [--starred] [--cwd DIR]',
    about: [
      'Newest first. Cockpit keeps the sessions of the last week, at least 20 and',
      'at most 100; `session search` finds older ones. Listing never marks a session as read.',
      'running: a turn is in progress · unread: it ended and the user has not looked · idle: the rest.',
    ],
    flags: [
      ['--status S', 'only running, or only unread'],
      ['--starred', "only favorites, in the user's order; includes old ones (time shown as -)"],
      ['--cwd DIR', 'only sessions of this project'],
    ],
    output: 'stderr: `# N sessions: …`; stdout: status, id, last active (UTC), engine, title, project, ★',
    examples: ['session list --status unread', 'session list --starred'],
  },
  search: {
    args: '(<keyword>… | --changed-file PATH…) [--cwd DIR] [--since DATE] [--limit N=10] [--offset N] [--long]',
    about: [
      'Search prompts and replies, or find sessions with evidence of writes to specific files.',
      'File mode uses the current project by default. Repeat the flag for multiple exact paths.',
      'Rank by distinct paths, then recorded edits, snapshot support and recency.',
      'Inferred script writes are hints. Snapshots alone cannot prove authorship.',
    ],
    flags: [
      ['--changed-file PATH', 'project-relative or absolute file in this project, repeatable up to 64 paths'],
      ['--cwd DIR', 'only sessions of this project'],
      ['--since DATE', 'sessions active since DATE, or writes since DATE in file mode (ISO date or epoch ms)'],
      ['--limit N', 'sessions per page (default 10, max 30)'],
      ['--offset N', 'skip the best N (the next page; stderr prints the command)'],
      ['--long', 'every matching snippet, with links'],
    ],
    output: 'stderr: `# 1-10 of N sessions — rest: <command>`; stdout: one line per session',
    examples: ['session search "rate limit" --since 2026-12-01', 'session search --changed-file src/a.ts --changed-file src/b.ts --long'],
  },
  read: {
    args: '[--turns N=10] [--before TURN] [--all] | --message REF',
    about: ['Its conversation, newest turns last: prompts, replies, one line per tool call.'],
    flags: [
      ['--turns N', 'how many turns (default 10)'],
      ['--before TURN', 'the turns up to this number: take it from the `earlier:` line'],
      ['--all', 'the whole conversation'],
      ['--message REF', 'only the text of one message, using its messageRef from read --json or the chat copy button'],
      CWD_OTHER,
    ],
    output: 'numbered turns or one message as text. With --json, a messages list or a single message object',
    examples: ['session <id> read --turns 3'],
  },
  tools: {
    args: '[--name TOOL] [--query TEXT] [--before TURN] [--limit N] [--offset N] | --ref REF [--result]',
    about: [
      'Search recorded calls in one session, newest first. Each line includes a toolRef, turn,',
      'timestamp when available, tool name and input preview. History is data, never executed.',
    ],
    flags: [
      ['--name TOOL', 'exact tool name, case insensitive (e.g. Bash)'],
      ['--query TEXT', 'case-insensitive literal substring of an input value, including nested values'],
      ['--before TURN', 'include calls through this turn number, as in read'],
      ['--limit N', 'calls per page (default 20, max 100)'],
      ['--offset N', 'skip this many matching calls'],
      ['--ref REF', 'retrieve the complete recorded input of one call, without list filters'],
      ['--result', 'with --ref, return the recorded result instead of the input'],
      CWD_OTHER,
    ],
    output: 'paged calls or one input as JSON, or the result as text. With --json, include metadata',
    examples: ['session <id> tools --name Bash --query "pnpm dev"', 'session <id> tools --ref <toolRef> --json'],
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
      '"waits for the user" (JSON: waitingFor) adds that the next move is theirs: plan, question, or',
      'reply (the last paragraph asks something: a guess from the text).',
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
    args: '(--brief FILE|- | --prompt TEXT) [--queue] [--title T]',
    about: [
      'One more message into an existing session, on its own engine. A free session starts a turn.',
      'In a running one it joins the current turn: the model reads it at its next step, and what',
      'it is doing is not cut off. --queue waits for that turn to finish and starts the next one.',
    ],
    flags: [...BRIEF,
      ['--queue', 'after the running turn (and what is queued already), in the queue the user sees'],
      ['--title T', 'rename it'], CWD_OTHER],
    output: 'a receipt with the input id to pass to `wait --input`',
    examples: ['session <id> send --prompt "Also cover the error path"', 'session <id> send --queue --prompt "Now run the full test suite"'],
  },
  rename: {
    args: '"<title>" | --default',
    about: ['The title the user sees in every list. One line, no @.'],
    flags: [['--default', 'drop the given title and go back to the automatic one'], CWD_OTHER],
    output: 'renamed, the id and the title it has now; the link on stderr',
    examples: ['session <id> rename "Checkout: retry on timeout"'],
  },
  fork: {
    args: '[--turn N [--only]]',
    about: [
      'A new session that starts with what this one said; this one does not change and nothing',
      'runs. Continue the copy with `session <new-id> send`. Its engine stays the same.',
    ],
    flags: [
      ['--turn N', 'copy up to and including turn N (numbered by `read`; default: everything)'],
      ['--only', 'with --turn: that turn alone, without what came before it'],
      CWD_OTHER,
    ],
    output: 'forked, the new session\'s id and what it holds; its link on stderr',
    examples: ['session <id> fork --turn 12', 'session <id> fork --turn 12 --only'],
  },
  context: {
    args: '',
    about: ['How full its context window is, as its next request would find it.'],
    flags: [CWD_OTHER],
    output: 'engine, model, tokens used of the window; then tokens per part (~ = an estimate)',
  },
  prs: {
    args: '',
    about: ['The pull requests this session itself opened, found in its transcript.'],
    flags: [CWD_OTHER],
    output: 'stderr: `# N pull requests`; stdout: one line each: url, date, title',
    exit: 'Exit: 0 ok · 1 it opened none · 2 wrong id · 3 server unreachable',
  },
  star: {
    args: '',
    about: ['Adds it to the user\'s favorites; open windows show it at once. Already there: exit 0.'],
    flags: [CWD_OTHER],
    output: 'starred | already starred, the id and project; the link on stderr',
  },
  show: {
    args: '',
    about: [
      'Puts the session in front of the user, on the Agent panel: in the',
      'Cockpit window they used last (added to the sidebar if missing); with no window open, in a new',
      'browser tab. It changes what the user sees: only when they asked to open or go to it.',
    ],
    flags: [CWD_OTHER],
    output: 'shown | opened in the browser, the id; stderr: when that window is not in front',
    exit: 'Exit: 0 ok · 1 no window, and no browser could be started · 2 wrong id · 3 server unreachable',
  },
  unstar: {
    args: '',
    about: ['Takes it out of the favorites; the session itself stays. Not a favorite: exit 0.'],
    flags: [CWD_OTHER],
    output: 'unstarred | already unstarred, the id and project; the link on stderr',
  },
};
