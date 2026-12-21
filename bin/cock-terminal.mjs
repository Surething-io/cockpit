#!/usr/bin/env node

/**
 * cockpit terminal — lifecycle, output analysis and prompt answering for
 * terminal bubbles.
 *
 * Like `cockpit browser`, a terminal can be created and destroyed from here.
 * Input is limited to what a script asks for — answer a prompt, Ctrl-C;
 * driving a full-screen TUI blind is not a goal:
 *
 *   cockpit terminal open "<cmd>" [--pty]     Start a command as a console bubble
 *   cockpit terminal <id> send [text]         Answer a prompt (text + Enter) / Ctrl-C
 *   cockpit terminal <id> close               Kill it and remove the bubble
 *
 * Every <id> action only reaches terminals connected for AI access (badge
 * clicked, or started via `open`) — the server answers 404 for the rest.
 *   cockpit terminal list                     Discover terminals
 *   cockpit terminal <id> [--json]            Status / meta
 *   cockpit terminal <id> output [flags]      Read + filter + global lineno
 *   cockpit terminal <id> wait <mode> [flags] Wait for pattern / idle / exit
 *
 * The CLI is a thin HTTP wrapper. All filtering, lineno bookkeeping, and
 * waiting happens on the server (see packages/feature/console/server/terminal).
 *
 * Global line numbers (`--since N`, `--around N`, `next` in JSON envelopes)
 * are MONOTONIC across the terminal's lifetime — they do not shift when the
 * server's ring buffer trims older lines. `firstAvailable` tells you the
 * smallest line still reachable; `truncated:true` tells you your cursor or
 * window fell partly outside the live buffer.
 */

import { serverPort } from './cockpitHome.mjs';
import { EXIT, HttpError, cockpitFetch, exitCodeOf, isUnreachable, logicalCwd, projectDir, serverBase } from './cli/client.mjs';
import { countBy, emitList } from './cli/list.mjs';

const args = process.argv.slice(2);

/* ───────────────────────────────────────────────────────────────────────── */
/* Bootstrap                                                                 */
/* ───────────────────────────────────────────────────────────────────────── */

const baseUrl = serverBase();

async function post(path, body, timeoutMs = 10000) {
  try {
    const res = await cockpitFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new HttpError(res.status, data);
    if (!data?.ok) throw new Error(data?.error || 'unknown error');
    return data.data;
  } catch (err) {
    if (isUnreachable(err)) {
      console.error(`Connection refused: Cockpit server not running at ${baseUrl}`);
      process.exit(EXIT.UNREACHABLE);
    }
    console.error(`Error: ${err.message}`);
    // A failed request exits as every command does (PDR-0004); ok:false on a
    // 200 is the action failing.
    process.exit(err instanceof HttpError ? exitCodeOf(err) : 1);
  }
}

/* ───────────────────────────────────────────────────────────────────────── */
/* Flag parsing — minimal, no dependency                                     */
/* ───────────────────────────────────────────────────────────────────────── */

/**
 * Parse `argv` looking for flags described by `spec`. Returns
 * `{flags, positional}`. Flags accept:
 *   - boolean (no value)
 *   - 'string' / 'number' (takes the next argv as value)
 *
 * Unknown flags fail loudly so typos surface.
 */
function parseFlags(argv, spec) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) {
      positional.push(tok);
      continue;
    }
    const name = tok.slice(2);
    if (!(name in spec)) {
      console.error(`Unknown flag: --${name}`);
      process.exit(2);
    }
    const type = spec[name];
    if (type === 'boolean') {
      flags[name] = true;
    } else {
      const val = argv[++i];
      if (val === undefined) {
        console.error(`Missing value for --${name}`);
        process.exit(2);
      }
      flags[name] = type === 'number' ? Number(val) : val;
      if (type === 'number' && Number.isNaN(flags[name])) {
        console.error(`--${name} requires a number, got "${val}"`);
        process.exit(2);
      }
    }
  }
  return { flags, positional };
}

/* ───────────────────────────────────────────────────────────────────────── */
/* Top-level help                                                            */
/* ───────────────────────────────────────────────────────────────────────── */

function printTopHelp() {
  console.log(`Long-running terminal bubbles inside Cockpit.

Create and close terminals, read / filter / wait on their output, and answer
simple prompts (y/N, a line of text, Ctrl-C). Not for driving full-screen TUIs.

Usage: cockpit terminal open "<command>" [--pty] [--cwd PATH] [--json]
       cockpit terminal <id> <action> [flags]
       cockpit terminal list

Subcommands:
  open "<command>"            Start a long-running command (dev server, watcher,
                              build…) as a bubble in the Console of the project
                              that owns --cwd (default: shell cwd). It runs
                              server-side, so it keeps going whether or not a
                              Cockpit window is open; prints the new <id>.
                              --pty for programs that need a real TTY.
  <id> send [text]            Type text + Enter (answer a prompt); see send --help
  <id> close                  Kill the command and remove its bubble
  list                        List the terminals you may operate (--json)

Access: a terminal the user started is off-limits until they connect it
(click its id badge in the Console; green dot = connected). Terminals you
start with \`open\` are connected from the start.
  <id>                        Show terminal status + FULL action cheat sheet
                              ← start here when you don't know what flags exist
  <id> output [flags]         Read buffered output (filter / context / cursor)
  <id> wait <mode> [flags]    Block until pattern / idle / exit / timeout

For specific flag docs:
  cockpit terminal <id>                    show all flags for this terminal
  cockpit terminal <id> output --help      output flags
  cockpit terminal <id> wait --help        wait flags

Quick orientation if you don't have an id yet:
  cockpit terminal list                    → pick a shortId from the list
  cockpit terminal <shortId>               → see status + full cheat sheet`);
}

/* ───────────────────────────────────────────────────────────────────────── */
/* list                                                                      */
/* ───────────────────────────────────────────────────────────────────────── */

async function cmdList(rest) {
  const { flags } = parseFlags(rest, { json: 'boolean' });
  const list = await post('/api/terminal/list', {});
  const listed = emitList({
    key: 'terminals', items: list, noun: 'terminal', json: flags.json,
    breakdown: countBy(list, (t) => (t.running ? 'running' : 'stopped')),
    line: (t) => `${t.running ? '●' : '○'} ${t.shortId}  ${t.running ? 'running' : 'stopped'}${t.usePty ? ' [pty]' : ''}  ${t.command}`,
  });
  if (flags.json) return;
  // Hint the next step. The cheat sheet on the meta page is the real entry
  // point — list alone doesn't tell you how to act on any of these ids.
  process.stderr.write(listed
    ? `# next: ${cockBin} terminal <shortId>   (status + full action cheat sheet)\n`
    : `# start one with: ${cockBin} terminal open "<command>"  — or ask the user to connect an existing one (click its id badge in the Console)\n`);
  if (!listed) process.exitCode = EXIT.EMPTY;
}

/* ───────────────────────────────────────────────────────────────────────── */
/* open / close                                                              */
/* ───────────────────────────────────────────────────────────────────────── */

// Dev server (3456) is only reachable via `cockpit-dev`, which has no alias.
const cockBin = String(serverPort()) === '3456' ? 'cockpit-dev' : 'cockpit';

async function cmdOpen(rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(`Usage: cockpit terminal open "<command>" [--pty] [--cwd PATH] [--json]

Start <command> as a terminal bubble in the Console of the project that owns
--cwd (default: the shell's cwd, which is also where the command runs).
Quote the command as ONE argument. The process runs server-side and keeps
running with no Cockpit window open; close it with \`<id> close\`.

  --pty        Run in a pseudo-terminal (TUIs, programs that check isatty)
  --cwd PATH   Directory to run in (default: current directory)
  --json       JSON envelope on stdout`);
    return;
  }
  const { flags, positional } = parseFlags(rest, { pty: 'boolean', cwd: 'string', json: 'boolean' });
  const command = positional.join(' ').trim();
  if (!command) {
    console.error('open requires a command, e.g.: cockpit terminal open "npm run dev"');
    process.exit(2);
  }
  const data = await post('/api/terminal/open', {
    command,
    cwd: flags.cwd ? projectDir(flags.cwd) : logicalCwd(),
    ...(flags.pty ? { pty: true } : {}),
  }, 30000);
  if (flags.json) {
    process.stdout.write(JSON.stringify(data) + '\n');
    return;
  }
  console.log(`${data.shortId}  →  started (pid ${data.pid}${data.usePty ? ', pty' : ''})`);
  console.log(`  command: ${data.command}`);
  console.log(`  cwd:     ${data.cwd}`);
  console.log(`  project: ${data.projectCwd}`);
  console.log(`  wait:    ${cockBin} terminal ${data.shortId} wait --pattern '<ready text>' --timeout 60 --print`);
  console.log(`  read:    ${cockBin} terminal ${data.shortId} output --tail 50`);
  console.log(`  close:   ${cockBin} terminal ${data.shortId} close`);
}

function printSendHelp() {
  console.log(`Usage: cockpit terminal <id> send [text] [--no-enter | --ctrl-c | --ctrl-d]

Type into a running command — for the prompts a script asks: y/N, a name,
"press Enter to continue". Not for driving full-screen TUIs (vim, menus):
you cannot see the screen, only its text.

  send y              Type "y" and press Enter
  send                Press Enter alone
  send abc --no-enter Type without Enter
  send --ctrl-c       Interrupt (SIGINT); the bubble stays, unlike close
  send --ctrl-d       End of input (EOF)

Enter is sent the way this terminal expects (\\r on a PTY, \\n on a pipe).
Typical loop:
  cockpit terminal <id> wait --pattern '\\[y/N\\]' --timeout 60
  cockpit terminal <id> send y
  cockpit terminal <id> output --tail 20`);
}

async function cmdSend(id, rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    printSendHelp();
    return;
  }
  const { flags, positional } = parseFlags(rest, {
    ['no-enter']: 'boolean', ['ctrl-c']: 'boolean', ['ctrl-d']: 'boolean',
  });
  const text = positional.join(' ');
  const control = flags['ctrl-c'] ? '\x03' : flags['ctrl-d'] ? '\x04' : null;
  if (control !== null) {
    if (text || flags['no-enter'] || (flags['ctrl-c'] && flags['ctrl-d'])) {
      console.error('--ctrl-c / --ctrl-d are sent alone; no text, no other flag');
      process.exit(2);
    }
    await post('/api/terminal/stdin', { id, data: control });
    console.log(`sent ${flags['ctrl-c'] ? 'Ctrl-C' : 'Ctrl-D'} to ${id}`);
    return;
  }
  const enter = !flags['no-enter'];
  if (!text && !enter) {
    console.error('Nothing to send: give text, or drop --no-enter to press Enter');
    process.exit(2);
  }
  await post('/api/terminal/stdin', { id, data: text, enter });
  console.log(`sent ${JSON.stringify(text)}${enter ? ' + Enter' : ''} to ${id}`);
  console.log(`  check: ${cockBin} terminal ${id} output --tail 20`);
}

async function cmdClose(id, rest) {
  const { flags } = parseFlags(rest, { json: 'boolean' });
  const data = await post('/api/terminal/close', { id });
  if (flags.json) {
    process.stdout.write(JSON.stringify(data) + '\n');
    return;
  }
  console.log(`closed ${data.shortId}${data.killed ? ' (process killed)' : ''}`);
}

/* ───────────────────────────────────────────────────────────────────────── */
/* <id> meta                                                                 */
/* ───────────────────────────────────────────────────────────────────────── */

function formatRelative(iso) {
  if (!iso) return 'never';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 1000) return 'just now';
  if (ms < 60000) return `${Math.floor(ms / 1000)}s ago`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ago`;
  return `${Math.floor(ms / 3600000)}h ago`;
}

/**
 * Cheat sheet rendered into the `<id>` meta output. AI agents have no memory
 * between tool calls — this is their entry point and must self-describe the
 * full surface area. Includes a copy-pasteable workflow section keyed off
 * the actual id so the agent can use it without templating.
 */
function actionsCheatSheet(id) {
  return `Available actions:

  cockpit terminal ${id} output [flags]      Read buffered output (filter + global lineno)
  cockpit terminal ${id} wait <mode> [flags] Block until pattern / idle / exit / timeout
  cockpit terminal ${id} send [text]         Type text + Enter / --ctrl-c / --no-enter
  cockpit terminal ${id} close               Kill the command and remove its bubble

Output — read mode (pick one, default = entire buffer):
  --since <N>         Continue from global line number N (cursor from previous call).
                      Line numbers are MONOTONIC and stable across ring buffer trims.
  --tail <N>          Last N complete lines
  --head <N>          First N complete lines still in the ring
  --around <N>        Window around global line N (use with --context)
  --context <K>       Context size for --around (default 5)

Output — filtering / display:
  --grep <regex>      Server-side regex over each line (post-strip)
  --ignore-case, -i   Case-insensitive grep
  --no-ansi/--keep-ansi              Strip ANSI control sequences (default: on)
  --collapse-cr/--keep-cr            Fold \\r overwrites within line (default: on)
  --with-lineno/--no-prefix          Lineno prefix (grep/around default: on)
  --max-bytes <N>     Cap response body (default 65536; trims oldest first)
  --json              JSON envelope on stdout

Output raw format:
  stdout = lines (each prefixed with "<lineno>: " in grep/around modes)
  stderr last line = {"next":N,"firstAvailable":M,"totalLines":T,"truncated":bool,"running":bool,"matched":K}
  Use the "next" value as --since for the next call to read only new output.

Wait — pick exactly one mode:
  --pattern <regex>   Wait until an output line matches (does NOT scan history,
                      only new output after this call)
  --idle <s>          Wait until s seconds elapse with no new output
  --exit              Wait until command exits
  --timeout <s>       Total deadline in seconds (default 30)
  --print             Echo received output to stdout
  --json              JSON envelope

Wait exit codes: 0=condition met, 1=timed out or other failure, 2=bad usage, 3=server unreachable.
(Before 1.1.21 a timeout exited 124.)

Common workflows:
  # Find error candidates with global line numbers
  cockpit terminal ${id} output --grep error -i

  # Inspect 15 lines around line 4920
  cockpit terminal ${id} output --around 4920 --context 15

  # Incremental read — pass 'next' from previous call's stderr
  cockpit terminal ${id} output --since 5100

  # Wait until build settles (3s idle)
  cockpit terminal ${id} wait --idle 3 --timeout 60

  # Answer a confirmation prompt
  cockpit terminal ${id} wait --pattern 'Continue\\?' --timeout 60
  cockpit terminal ${id} send y

  # Wait until dev server announces ready
  cockpit terminal ${id} wait --pattern 'Ready in' --timeout 90 --print

  # Programmatic — both stdout/stderr fields available in one JSON
  cockpit terminal ${id} output --tail 50 --json | jq .`;
}

async function cmdMeta(id, rest) {
  // `<id> --help` / `<id> -h` is the same as `<id>` itself — the meta page
  // already IS the cheat sheet for that bubble (it lists every available
  // action). Strip the flag here so parseFlags doesn't reject it as
  // "Unknown flag: --help".
  rest = rest.filter((a) => a !== '--help' && a !== '-h');
  const { flags } = parseFlags(rest, { json: 'boolean' });
  const meta = await post('/api/terminal/meta', { id });
  if (flags.json) {
    process.stdout.write(JSON.stringify(meta) + '\n');
    return;
  }
  const mode = meta.usePty ? 'pty' : 'pipe';
  if (meta.running) {
    console.log(`Terminal ${meta.shortId} (running, ${mode})`);
    console.log(`  command:      ${meta.command}`);
    console.log(`  pid:          ${meta.pid}`);
    if (meta.cwd) console.log(`  cwd:          ${meta.cwd}`);
    console.log(`  started:      ${formatRelative(meta.startedAt)}`);
    console.log(`  last output:  ${formatRelative(meta.lastOutputAt)}`);
    const truncTag =
      meta.firstAvailable > 0
        ? ` (truncated, first available line ${meta.firstAvailable})`
        : '';
    console.log(`  output:       ${meta.totalLines} lines${truncTag}`);
    console.log('');
    console.log(actionsCheatSheet(meta.shortId));
  } else {
    console.log(`Terminal ${meta.shortId} (stopped)`);
    console.log(`  command:      ${meta.command}`);
    console.log('');
    console.log('Output of stopped terminals is read from JSONL history; live cursor/grep/wait do not apply.');
  }
}

/* ───────────────────────────────────────────────────────────────────────── */
/* <id> output                                                               */
/* ───────────────────────────────────────────────────────────────────────── */

const OUTPUT_FLAG_SPEC = {
  // read mode (mutually exclusive)
  since: 'number',
  tail: 'number',
  head: 'number',
  around: 'number',
  context: 'number',
  // filtering
  grep: 'string',
  ['ignore-case']: 'boolean',
  i: 'boolean', // alias for ignore-case
  // display
  ['no-ansi']: 'boolean',
  ['keep-ansi']: 'boolean',
  ['collapse-cr']: 'boolean',
  ['keep-cr']: 'boolean',
  ['with-lineno']: 'boolean',
  ['no-prefix']: 'boolean',
  ['max-bytes']: 'number',
  json: 'boolean',
};

function printOutputHelp() {
  console.log(`Usage: cockpit terminal <id> output [flags]

Read modes (pick one, default = entire buffer):
  --since <N>         Continue from global line number N (cursor)
  --tail <N>          Last N complete lines
  --head <N>          First N complete lines still in the ring
  --around <N>        Lines around global line N (use with --context)
  --context <K>       Context size for --around (default 5)

Filtering:
  --grep <regex>      Server-side regex over each line (post-strip)
  --ignore-case, -i   Case-insensitive grep
  --since <N>         May be combined with --grep to bound scan

Display:
  --no-ansi           Strip ANSI control sequences (default: on; --keep-ansi to disable)
  --keep-ansi         Force-keep ANSI
  --collapse-cr       Fold \\r-overwrites within each line (default: on; --keep-cr to disable)
  --keep-cr           Force-keep \\r
  --with-lineno       Prefix each line with "<lineno>: "
  --no-prefix         Force no lineno prefix
  --max-bytes <N>     Cap response body (default 65536; trims oldest first)
  --json              Return JSON envelope on stdout

Default prefix behaviour:
  --grep / --around   prefix on
  --since/--tail/--head  prefix off
`);
}

async function cmdOutput(id, rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    printOutputHelp();
    return;
  }
  const { flags } = parseFlags(rest, OUTPUT_FLAG_SPEC);

  // Reconcile keep- / no- conflicts (later flag wins).
  const ansiFlag =
    flags['keep-ansi'] ? false : flags['no-ansi'] ? true : undefined;
  const crFlag =
    flags['keep-cr'] ? false : flags['collapse-cr'] ? true : undefined;

  const body = {
    id,
    ...(typeof flags.since === 'number' ? { since: flags.since } : {}),
    ...(typeof flags.tail === 'number' ? { tail: flags.tail } : {}),
    ...(typeof flags.head === 'number' ? { head: flags.head } : {}),
    ...(typeof flags.around === 'number' ? { around: flags.around } : {}),
    ...(typeof flags.context === 'number' ? { context: flags.context } : {}),
    ...(flags.grep ? { grep: flags.grep } : {}),
    ...(flags['ignore-case'] || flags.i ? { ignoreCase: true } : {}),
    ...(ansiFlag !== undefined ? { noAnsi: ansiFlag } : {}),
    ...(crFlag !== undefined ? { collapseCr: crFlag } : {}),
    ...(typeof flags['max-bytes'] === 'number'
      ? { maxBytes: flags['max-bytes'] }
      : {}),
  };

  const data = await post('/api/terminal/output', body, 30000);

  if (flags.json) {
    process.stdout.write(JSON.stringify(data) + '\n');
    return;
  }

  // Default prefix: on for grep/around, off otherwise. Explicit
  // --with-lineno / --no-prefix override.
  const grepOrAround = !!flags.grep || typeof flags.around === 'number';
  let withLineno = grepOrAround;
  if (flags['with-lineno']) withLineno = true;
  if (flags['no-prefix']) withLineno = false;

  for (const m of data.matches) {
    if (withLineno) {
      process.stdout.write(`${m.lineno}: ${m.text}\n`);
    } else {
      process.stdout.write(`${m.text}\n`);
    }
  }

  // Idle interactive prompt heuristic: when a PTY terminal hasn't run any
  // command, its buffer is dominated by zsh prompt redraws (`\r\x1b[K…`).
  // After strip-ansi + collapse-cr these collapse to empty strings, so the
  // user sees blank lines and may think the call is broken. Tell them.
  if (
    data.matches.length > 0 &&
    data.matches.every((m) => m.text === '')
  ) {
    process.stderr.write(
      `(${data.matches.length} lines returned, all empty after strip-ansi + ` +
      `collapse-cr — likely an idle interactive shell. ` +
      `Use --keep-ansi --keep-cr to see raw bytes, ` +
      `or wait for actual command output.)\n`,
    );
  }

  // Cursor + truncation info on stderr so AI can pipe stdout cleanly.
  const meta = {
    next: data.next,
    firstAvailable: data.firstAvailable,
    totalLines: data.totalLines,
    truncated: data.truncated,
    running: data.running,
    matched: data.matches.length,
  };
  process.stderr.write(JSON.stringify(meta) + '\n');
}

/* ───────────────────────────────────────────────────────────────────────── */
/* <id> wait                                                                 */
/* ───────────────────────────────────────────────────────────────────────── */

const WAIT_FLAG_SPEC = {
  pattern: 'string',
  idle: 'number',
  exit: 'boolean',
  timeout: 'number',
  print: 'boolean',
  json: 'boolean',
};

function printWaitHelp() {
  console.log(`Usage: cockpit terminal <id> wait [flags]

Modes (exactly one):
  --pattern <regex>   Wait until an output line matches regex. Lines are
                      matched whole (ANSI stripped, \\r collapsed) however the
                      output was chunked; a line with no newline yet (a
                      prompt) is matched once output pauses for 200ms
  --idle <s>          Wait until s seconds elapse without new output
  --exit              Wait until the command exits

Common:
  --timeout <s>       Total deadline (default 30s)
  --print             Echo received output to stdout (only meaningful for --pattern / --idle)
  --json              JSON envelope instead of text

Exit codes:
  0    condition satisfied
  1    timed out before it was (or another failure) — was 124 before 1.1.21
  2    bad usage, or the server rejected the request
  3    server unreachable
`);
}

async function cmdWait(id, rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    printWaitHelp();
    return;
  }
  const { flags } = parseFlags(rest, WAIT_FLAG_SPEC);
  const modeCount =
    (flags.pattern ? 1 : 0) +
    (typeof flags.idle === 'number' ? 1 : 0) +
    (flags.exit ? 1 : 0);
  if (modeCount !== 1) {
    console.error('wait requires exactly one of --pattern / --idle / --exit');
    process.exit(2);
  }

  const timeoutSec = typeof flags.timeout === 'number' ? flags.timeout : 30;
  const body = {
    id,
    timeout: timeoutSec,
    ...(flags.pattern ? { pattern: flags.pattern } : {}),
    ...(typeof flags.idle === 'number' ? { idle: flags.idle } : {}),
    ...(flags.exit ? { waitExit: true } : {}),
    ...(flags.print ? { printOutput: true } : {}),
  };
  // Allow the HTTP socket a bit longer than the server-side deadline so we
  // don't race the server's `outcome:"timeout"` response.
  const data = await post('/api/terminal/wait', body, (timeoutSec + 5) * 1000);

  if (flags.json) {
    process.stdout.write(JSON.stringify(data) + '\n');
  } else {
    if (data.output) process.stdout.write(data.output);
    process.stderr.write(JSON.stringify(data) + '\n');
  }
  // A timeout is "the condition did not happen" — the PDR-0004 code for an
  // empty result, like every other command (it was GNU timeout's 124).
  process.exit(data.outcome === 'timeout' ? 1 : 0);
}

/* ───────────────────────────────────────────────────────────────────────── */
/* Top-level dispatch                                                        */
/* ───────────────────────────────────────────────────────────────────────── */

async function run() {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printTopHelp();
    return;
  }
  // `list --help` / `<id> close --help` explain, never act. (open, output, wait
  // and send print their own, more detailed help.)
  if ((args[0] === 'list' || args[1] === 'close') && (args.includes('--help') || args.includes('-h'))) {
    printTopHelp();
    return;
  }

  // list / open are the id-less subcommands. (A shortId is four lowercase
  // letters, so a terminal literally named `open` is shadowed — the same
  // trade-off `list` and `cockpit browser open` already make.)
  if (args[0] === 'list') {
    await cmdList(args.slice(1));
    return;
  }
  if (args[0] === 'open') {
    await cmdOpen(args.slice(1));
    return;
  }

  const id = args[0];
  const action = args[1];
  const rest = args.slice(2);

  if (!action || action === '--help' || action === '-h' || action === '--json') {
    // `cockpit terminal <id>` or `cockpit terminal <id> --json` → meta
    const extras = action ? [action, ...rest] : rest;
    await cmdMeta(id, extras);
    return;
  }

  if (action === 'output') {
    await cmdOutput(id, rest);
    return;
  }

  if (action === 'wait') {
    await cmdWait(id, rest);
    return;
  }

  if (action === 'send') {
    await cmdSend(id, rest);
    return;
  }

  if (action === 'close') {
    await cmdClose(id, rest);
    return;
  }

  console.error(`Unknown action: ${action}`);
  printTopHelp();
  process.exit(2);
}

export const done = run();
