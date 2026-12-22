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
import { domainHelp, verbHelp } from './cli/help.mjs';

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
  console.log(domainHelp('terminal'));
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
  // Empty is exit 1 in either format (constraints/cli-exit-code-ignores-format).
  if (!listed) process.exitCode = EXIT.EMPTY;
  if (flags.json) return;
  // Hint the next step. The meta page (status + verb list) is the real entry
  // point — list alone doesn't tell you how to act on any of these ids.
  process.stderr.write(listed
    ? `# next: ${cockBin} terminal <shortId>   (its status and verbs)\n`
    : `# start one with: ${cockBin} terminal open "<command>"  — or ask the user to connect an existing one (click its id badge in the Console)\n`);
}

/* ───────────────────────────────────────────────────────────────────────── */
/* open / close                                                              */
/* ───────────────────────────────────────────────────────────────────────── */

// Dev server (3456) is only reachable via `cockpit-dev`, which has no alias.
const cockBin = String(serverPort()) === '3456' ? 'cockpit-dev' : 'cockpit';

async function cmdOpen(rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(verbHelp('terminal', 'open'));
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
  console.log(verbHelp('terminal', 'send'));
}

async function cmdSend(id, rest) {
  if (rest.includes('--help') || rest.includes('-h')) {
    printSendHelp();
    return;
  }
  const { flags, positional } = parseFlags(rest, {
    ['no-enter']: 'boolean', ['ctrl-c']: 'boolean', ['ctrl-d']: 'boolean', json: 'boolean',
  });
  const report = (sent, human) => console.log(flags.json ? JSON.stringify({ id, sent }) : human);
  const text = positional.join(' ');
  const control = flags['ctrl-c'] ? '\x03' : flags['ctrl-d'] ? '\x04' : null;
  if (control !== null) {
    if (text || flags['no-enter'] || (flags['ctrl-c'] && flags['ctrl-d'])) {
      console.error('--ctrl-c / --ctrl-d are sent alone; no text, no other flag');
      process.exit(2);
    }
    await post('/api/terminal/stdin', { id, data: control });
    const key = flags['ctrl-c'] ? 'Ctrl-C' : 'Ctrl-D';
    report(key, `sent ${key} to ${id}`);
    return;
  }
  const enter = !flags['no-enter'];
  if (!text && !enter) {
    console.error('Nothing to send: give text, or drop --no-enter to press Enter');
    process.exit(2);
  }
  await post('/api/terminal/stdin', { id, data: text, enter });
  report(enter ? `${text}\n` : text, `sent ${JSON.stringify(text)}${enter ? ' + Enter' : ''} to ${id}`);
  if (!flags.json) console.log(`  check: ${cockBin} terminal ${id} output --tail 20`);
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

async function cmdMeta(id, rest) {
  // `<id> --help` / `<id> -h` is the same as `<id>` itself — the meta page
  // already lists the verbs for that bubble (it lists every available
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
    console.log(domainHelp('terminal', { id: meta.shortId }));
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
  console.log(verbHelp('terminal', 'output'));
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
  const matches = data.matches ?? [];
  // Like grep: a --grep that matched nothing is exit 1, in either format.
  if (flags.grep && !matches.length) process.exitCode = EXIT.EMPTY;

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

  for (const m of matches) {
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
    matches.length > 0 &&
    matches.every((m) => m.text === '')
  ) {
    process.stderr.write(
      `(${matches.length} lines returned, all empty after strip-ansi + ` +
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
    matched: matches.length,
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
  console.log(verbHelp('terminal', 'wait'));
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
