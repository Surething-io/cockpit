/** Help for `cockpit terminal` — rendered by ../help.mjs. */

export const notes = [
  'Long-running commands (dev servers, watchers, builds) as Console bubbles: read, filter and',
  'wait on their output, answer simple prompts. Not for driving full-screen TUIs.',
  'A terminal the user started is off-limits until they connect it (click its id badge in the',
  'Console; green dot = connected). Terminals you `open` are connected from the start.',
  '`cockpit terminal <id>` shows its status.',
];
export const exit = 'Exit: 0 ok · 1 empty / timed out · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '',
    output: 'stderr: `# N terminals …`; stdout: one line per terminal you may operate',
  },
  open: {
    args: '"<command>" [--pty] [--cwd PATH]',
    about: [
      'Runs <command> (quoted as ONE argument) as a bubble in the Console of the project that',
      'owns --cwd. It runs server-side and keeps going with no Cockpit window open.',
    ],
    flags: [
      ['--pty', 'a pseudo-terminal, for programs that check isatty'],
      ['--cwd PATH', 'where it runs, and whose Console (default: the current directory)'],
    ],
    output: 'the new <id>',
    examples: [`terminal open "npm run dev"`],
  },
  output: {
    args: '[--tail N | --head N | --since N | --around N [--context K]] [--grep RE [-i]]',
    about: ['Default: the whole buffer. Lines carry a global number, so `--since` is a cursor.'],
    flags: [
      ['--tail N', 'last N lines'],
      ['--head N', 'first N lines still in the buffer'],
      ['--since N', 'from global line N on (combines with --grep)'],
      ['--around N', 'lines around line N; --context K of them (default 5)'],
      ['--grep RE', 'only lines matching RE; --ignore-case (-i)'],
      ['--with-lineno', 'prefix "<lineno>: " (on by default with --grep / --around; --no-prefix)'],
      ['--keep-ansi', 'keep ANSI sequences (stripped by default; --no-ansi)'],
      ['--keep-cr', 'keep \\r overwrites (folded by default; --collapse-cr)'],
      ['--max-bytes N', 'cap the answer (default 65536; the oldest lines go first)'],
    ],
    output: 'the lines; stderr: one JSON line with the cursor (next, totalLines, truncated, matched)',
    exit: 'Exit: 0 ok · 1 --grep matched nothing · 2 usage / no such terminal · 3 server unreachable',
    examples: ['<id> output --grep error -i --tail 200'],
  },
  wait: {
    args: '--pattern RE | --idle SEC | --exit [--timeout SEC=30] [--print]',
    flags: [
      ['--pattern RE', 'an output line matches (a prompt with no newline counts once output'],
      ['', 'pauses for 200ms)'],
      ['--idle SEC', 'no new output for SEC seconds'],
      ['--exit', 'the command exits'],
      ['--timeout SEC', 'give up after SEC (default 30)'],
      ['--print', 'echo the output received meanwhile'],
    ],
    output: 'what happened (matched line, idle, exit code)',
    exit: 'Exit: 0 condition met · 1 timed out · 2 usage / rejected · 3 server unreachable',
    examples: [`<id> wait --pattern 'Ready in' --timeout 90`],
  },
  send: {
    args: '[text] [--no-enter | --ctrl-c | --ctrl-d]',
    about: ['Types into the running command — y/N, a name, "press Enter". Enter is sent the way',
      'this terminal expects (\\r on a PTY, \\n on a pipe). No text: just Enter.'],
    flags: [
      ['--no-enter', 'type without pressing Enter'],
      ['--ctrl-c', 'interrupt (SIGINT); the bubble stays, unlike close'],
      ['--ctrl-d', 'end of input (EOF)'],
    ],
    output: 'one line (--json: { id, sent })',
    examples: [`<id> wait --pattern '\\[y/N\\]' --timeout 60 && cockpit terminal <id> send y`],
  },
  close: { args: '', about: ['Kills the command and removes its bubble.'], output: 'one line' },
};
