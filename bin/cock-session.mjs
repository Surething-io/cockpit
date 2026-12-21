#!/usr/bin/env node
/**
 * cockpit session — start, follow, stop and search agent sessions (PDR-0004).
 *
 *   cockpit session delegate --engine E [--cwd DIR] [--title T] (--brief FILE|- | --prompt TEXT)
 *   cockpit session search <keyword>… [--cwd DIR] [--since DATE] [--limit N] [--offset N] [--long]
 *   cockpit session <id> read   [--turns N=10] [--before TURN] [--all]
 *   cockpit session <id> status [--full] [--input ID]
 *   cockpit session <id> wait   [--input ID] [--budget SEC] [--full]
 *   cockpit session <id> stop
 *   cockpit session <id> send   (--brief FILE|- | --prompt TEXT) [--title T]
 *
 * A session is addressed by its id alone; `--cwd` only settles an id that lives
 * in more than one project. `wait` owns the poll loop the /dl, /session-run and
 * /bot-run skills used to carry in bash: `running` keeps waiting, any other
 * status ends it, a failed call is retried, a rejected one (4xx) ends at once.
 *
 * Exit codes: 0 ok · 1 no search hits · 2 usage / rejected · 3 server unreachable
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXIT, HttpError, callJson, failWith, printJsonDoc, projectDir } from './cli/client.mjs';
import { cliName, emitList, oneLine } from './cli/list.mjs';
import { shellWord } from './cli/shim.mjs';

const BOOLEAN_FLAGS = new Set(['full', 'json', 'help', 'h', 'all', 'long']);

function parse(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) { flags[key] = true; continue; }
    const value = argv[i + 1];
    if (value === undefined) usage(`--${key} needs a value`);
    flags[key] = value;
    i++;
  }
  return { flags, positional };
}

const HELP = `Usage:
  cockpit session delegate --engine E [--cwd DIR] [--model M] [--title T] (--brief FILE|- | --prompt TEXT)
                                    Start a new session on an engine, in a project; prints its receipt
  cockpit session search <keyword>… [--cwd DIR] [--since DATE] [--limit N=10] [--offset N] [--long]
                                    Search every past session's prompts and replies: one line per
                                    session, best first; stderr says how many matched and the
                                    command for the next page (--long: every snippet and link)
  cockpit session <id> read [--turns N=10] [--before TURN] [--all]
                                    Its conversation, newest turns last: prompts, replies and one
                                    line per tool call (--json: the messages as Cockpit holds them)
  cockpit session <id> status [--full] [--input ID]
                                    running | done | failed | incomplete, the last reply and a link
  cockpit session <id> wait [--input ID] [--budget SEC=540] [--full]
                                    Wait until it is not running, at most --budget seconds;
                                    "running" at the end means run the same wait again
  cockpit session <id> stop         Stop its running turn (the session stays; it can be continued)
  cockpit session <id> send (--brief FILE|- | --prompt TEXT) [--title T]
                                    One more message into an existing session; it keeps its own
                                    engine, and a busy session takes it when it gets there

  --brief -        read the brief from stdin (kept in a temp file the session reads later)
  --input ID       follow the message a \`send\` returned, not whatever the session last did
  --cwd DIR        delegate: the project to run in (default: this Cockpit session's own
                   directory, else the current one); other verbs: only needed when the id
                   lives in more than one project
  --json           one JSON document with "version"

Engines: claude codex deepseek kimi glm ark bailian ollama grok agy
  Inside a Cockpit agent run --engine defaults to that run's engine; elsewhere it is required.

Exit: 0 ok · 1 no search hits · 2 usage / rejected · 3 server unreachable`;

function usage(msg) {
  process.stderr.write(`cockpit session: ${msg}\nRun \`cockpit session --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

/** The task text as the server wants it: a brief path, or an inline prompt. */
function task(flags) {
  if (flags.brief && flags.prompt) usage('give --brief or --prompt, not both');
  if (flags.prompt) return { prompt: flags.prompt };
  if (!flags.brief) usage('--brief FILE (or -) or --prompt TEXT is required');
  if (flags.brief !== '-') return { briefPath: resolve(flags.brief) };
  // The session reads the brief after we return, so it must outlive this process.
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-brief-'));
  const file = join(dir, 'brief.md');
  writeFileSync(file, readFileSync(0));
  return { briefPath: file };
}

function printReceipt(r) {
  console.log(`${r.existing ? 'Sent' : 'Delegated'} "${r.title}" to ${r.engine} in ${r.cwd}`);
  console.log(`  session  ${r.sessionId}`);
  if (r.inputId) console.log(`  input    ${r.inputId}`);
  console.log(`  link     ${r.link}`);
  console.log(`Wait for it: cockpit session ${r.sessionId} wait${r.inputId ? ` --input ${r.inputId}` : ''}`);
}

function printReport(r) {
  console.log(`${r.status}  ${r.title || '(untitled)'}${r.engine ? `  [${r.engine}]` : ''}`);
  console.log(`  cwd   ${r.cwd}`);
  console.log(`  link  ${r.link}`);
  if (r.lastReply) {
    console.log('--- last reply ---');
    console.log(r.lastReply);
    if (r.lastReplyTruncated) console.log('--- cut; add --full for all of it ---');
  }
}

const statusQuery = (sessionId, flags, cwd) => ({
  sessionId,
  cwd: cwd ?? (flags.cwd ? projectDir(flags.cwd) : undefined),
  full: flags.full ? '1' : undefined,
  inputId: flags.input,
});

// ─── collection verbs ───────────────────────────────────────────────────────

async function delegate(flags) {
  const body = {
    // Inside a Cockpit run, COCKPIT_CWD is the session's own directory; `cd` this
    // turn made must not move the child (the bot-run skill learned that the hard way).
    cwd: projectDir(flags.cwd),
    ...(flags.engine ? { engine: flags.engine } : {}),
    ...(flags.model ? { model: flags.model } : {}),
    ...(flags.title ? { title: flags.title } : {}),
    ...task(flags),
  };
  const receipt = await callJson('/api/sessions/delegate', { method: 'POST', body });
  if (flags.json) printJsonDoc(receipt);
  else printReceipt(receipt);
}

async function search(flags, terms) {
  if (terms.length === 0) usage('give at least one keyword');
  const data = await callJson('/api/sessions/search', {
    query: { q: terms, cwd: flags.cwd ? projectDir(flags.cwd) : undefined, since: flags.since, limit: flags.limit, offset: flags.offset },
  });
  const results = data?.results ?? [];
  const { results: _r, total, offset, truncated: _t, ...doc } = data ?? {};
  const day = (r) => new Date(r.updatedAt).toISOString().slice(0, 10);
  const listed = emitList({
    key: 'results', items: results, total: total ?? results.length, offset: offset ?? 0, doc,
    noun: ['session', 'sessions'], json: flags.json, long: !!flags.long,
    line: (r) => `${r.sessionId}  ${day(r)}  ${r.engine}  ${r.title || '(untitled)'}${r.cwd ? `  ${r.cwd}` : ''}`
      + `${r.snippets?.[0] ? `  … ${oneLine(r.snippets[0]).slice(0, 100)}` : ''}`,
    detail: (r) => [
      `${day(r)}  ${r.engine}  ${r.title || '(untitled)'}`,
      ...(r.cwd ? [`  cwd   ${r.cwd}`] : []),
      `  id    ${r.sessionId}`,
      ...(r.link ? [`  link  ${r.link}`] : []),
      ...(r.snippets ?? []).map((x) => `  … ${oneLine(x)}`),
    ].join('\n'),
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

// ─── instance verbs ─────────────────────────────────────────────────────────

/** One line of a tool call's input: the field that says what it did, else the whole input. */
function toolLine(tc) {
  const input = tc.input ?? {};
  const pick = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query
    ?? input.description ?? input.prompt;
  const text = typeof pick === 'string' ? pick : JSON.stringify(input);
  const flat = text.replace(/\s+/g, ' ').trim();
  return `  · ${tc.name}${flat ? `  ${flat.length > 160 ? `${flat.slice(0, 157)}...` : flat}` : ''}${tc.isError ? '  (failed)' : ''}`;
}

async function read(sessionId, flags) {
  const turns = flags.turns === undefined ? 10 : Number(flags.turns);
  if (!flags.all && (!Number.isInteger(turns) || turns < 1)) usage('--turns needs a whole number of turns, 1 or more');
  const before = flags.before === undefined ? undefined : Number(flags.before);
  if (before !== undefined && (!Number.isInteger(before) || before < 0)) usage('--before needs a turn number');
  const page = await callJson('/api/session-by-path', {
    method: 'POST',
    body: {
      sessionId,
      ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}),
      ...(flags.all ? {} : { limit: turns }),
      ...(before !== undefined ? { beforeTurnIndex: before } : {}),
    },
  });
  const messages = (page?.messages ?? []).filter((m) => m.role !== 'system' || m.systemEvent);
  const start = page?.startTurnIndex ?? 0;
  const total = page?.totalTurns ?? 0;
  if (flags.json) {
    printJsonDoc({
      sessionId, title: page?.title, engine: page?.engine,
      totalTurns: total, startTurnIndex: start, hasMore: !!page?.hasMore,
      messages: messages.map((m) => ({
        role: m.role, content: m.content, ...(m.timestamp ? { timestamp: m.timestamp } : {}),
        ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((tc) => ({
          name: tc.name, input: tc.input,
          ...(tc.result !== undefined ? { result: tc.result } : {}),
          ...(tc.resultLength !== undefined ? { resultLength: tc.resultLength } : {}),
          ...(tc.isError ? { isError: true } : {}),
        })) } : {}),
      })),
    });
  } else {
    const end = before === undefined ? total : Math.min(before, total);
    const shown = end <= start ? 'no turns' : `turns ${start + 1}-${end} of ${total}`;
    console.log(`${page?.title || '(untitled)'}${page?.engine ? `  [${page.engine}]` : ''}  ${shown}`);
    if (page?.hasMore) console.log(`  earlier: ${shellWord(cliName())} session ${sessionId} read --before ${start}`);
    for (const m of messages) {
      const when = m.timestamp ? ` · ${m.timestamp.replace('T', ' ').slice(0, 16)}` : '';
      console.log(`\n── ${m.role === 'system' ? 'event' : m.role}${when}`);
      if (m.content?.trim()) console.log(m.content.trim());
      for (const tc of m.toolCalls ?? []) console.log(toolLine(tc));
    }
  }
  if (messages.length === 0) process.exit(EXIT.EMPTY);
}

async function status(sessionId, flags) {
  const report = await callJson('/api/sessions/status', { query: statusQuery(sessionId, flags) });
  if (flags.json) printJsonDoc(report);
  else printReport(report);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wait(sessionId, flags) {
  const budgetMs = Number(flags.budget ?? 540) * 1000;
  if (!Number.isFinite(budgetMs) || budgetMs < 0) usage('--budget takes seconds');
  const pollMs = flags['poll-ms'] !== undefined ? Number(flags['poll-ms']) : null;
  const started = Date.now();
  const deadline = started + budgetMs;
  let cwd;
  let last = null;
  for (;;) {
    try {
      last = await callJson('/api/sessions/status', { query: statusQuery(sessionId, flags, cwd) });
      cwd = last.cwd;
      if (last.status !== 'running') break;
    } catch (err) {
      // Rejected = the call is wrong (bad id, bad cwd): waiting cannot fix it.
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) failWith('cockpit session wait', err);
      process.stderr.write(`+${Math.round((Date.now() - started) / 1000)}s ${sessionId}: ${err.message} — retrying\n`);
    }
    const now = Date.now();
    if (now >= deadline) break;
    const interval = pollMs ?? (now - started < 30_000 ? 5_000 : 15_000);
    await sleep(Math.min(interval, deadline - now));
  }
  if (!last) {
    process.stderr.write(`cockpit session wait: no answer from Cockpit within ${budgetMs / 1000}s\n`);
    process.exit(EXIT.UNREACHABLE);
  }
  if (flags.json) printJsonDoc(last);
  else {
    printReport(last);
    if (last.status === 'running') console.log(`still running — run the same wait again: cockpit session ${sessionId} wait${flags.input ? ` --input ${flags.input}` : ''}`);
  }
}

async function stop(sessionId, flags) {
  const res = await callJson('/api/chat/stop', { method: 'POST', body: { sessionId } });
  const stopped = !!res?.ok;
  let report = null;
  try {
    report = await callJson('/api/sessions/status', { query: statusQuery(sessionId, flags) });
  } catch { /* the stop itself is the answer; the status is a courtesy */ }
  if (flags.json) { printJsonDoc({ stopped, ...(report ?? { sessionId }) }); return; }
  console.log(stopped ? 'Stopped the running turn.' : 'Nothing was running.');
  if (report) printReport(report);
}

async function send(sessionId, flags) {
  if (flags.engine || flags.model) usage('a session keeps its own engine and model; drop --engine / --model');
  const body = {
    sessionId,
    ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}),
    ...(flags.title ? { title: flags.title } : {}),
    ...task(flags),
  };
  const receipt = await callJson('/api/sessions/delegate', { method: 'POST', body });
  if (flags.json) printJsonDoc(receipt);
  else printReceipt(receipt);
}

// ─── dispatch ───────────────────────────────────────────────────────────────

const COLLECTION = { delegate, search };
const INSTANCE = { read, status, wait, stop, send };

async function run() {
  const { flags, positional } = parse(process.argv.slice(2));
  const [first, second, ...rest] = positional;
  if (!first) {
    console.log(HELP);
    process.exit(flags.help ? EXIT.OK : EXIT.USAGE);
  }
  try {
    if (COLLECTION[first]) {
      if (flags.help) { console.log(HELP); return; }
      await COLLECTION[first](flags, [second, ...rest].filter((x) => x !== undefined));
      return;
    }
    if (!second || flags.help) { console.log(HELP); return; }
    const verb = INSTANCE[second];
    if (!verb) usage(`unknown action "${second}" — one of ${Object.keys(INSTANCE).join(', ')}`);
    await verb(first, flags);
  } catch (err) {
    failWith(`cockpit session ${COLLECTION[first] ? first : second}`, err);
  }
}

export const done = run();
