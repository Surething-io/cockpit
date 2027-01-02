#!/usr/bin/env node
/**
 * cockpit session — start, follow, stop, list and search agent sessions (PDR-0004).
 *
 *   cockpit session delegate --engine E [--cwd DIR] [--title T] (--brief FILE|- | --prompt TEXT)
 *   cockpit session list [--status running|unread] [--starred] [--cwd DIR]
 *   cockpit session search <keyword>… | --changed-file PATH… [--cwd DIR] [--since DATE] [--limit N] [--offset N] [--long]
 *   cockpit session <id> read   [--turns N=10] [--before TURN] [--all] | --message REF
 *   cockpit session <id> tools  [--name TOOL] [--query TEXT] [--before TURN] [--limit N] [--offset N] | --ref REF [--result]
 *   cockpit session <id> status [--full] [--input ID]
 *   cockpit session <id> wait   [--input ID] [--budget SEC] [--full]
 *   cockpit session <id> stop
 *   cockpit session <id> send   (--brief FILE|- | --prompt TEXT) [--queue] [--title T]
 *   cockpit session <id> star | unstar
 *   cockpit session <id> show
 *   cockpit session <id> rename "<title>" | --default
 *   cockpit session <id> fork   [--turn N [--only]]
 *   cockpit session <id> context
 *   cockpit session <id> prs
 *
 * A session is addressed by its id alone; `--cwd` only settles an id that lives
 * in more than one project. `wait` owns the poll loop the /dl, /session-run and
 * /bot-run skills used to carry in bash: `running` keeps waiting, any other
 * status ends it, a failed call is retried, a rejected one (4xx) ends at once.
 *
 * Exit codes: 0 ok · 1 nothing listed · 2 usage / rejected · 3 server unreachable
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXIT, HttpError, callJson, failWith, onWords, printJsonDoc, projectDir } from './cli/client.mjs';
import { cliName, countBy, emitList, oneLine } from './cli/list.mjs';
import { shellWord } from '../packages/shared/utils/src/shellWord.mjs';
import { queuedNote, waitCommand } from './cli/receipt.mjs';
import { show as showInWindow } from './cli/show.mjs';
import { domainHelp } from './cli/help.mjs';
import { given } from './cli/flags.mjs';

function usage(msg) {
  process.stderr.write(`cockpit session: ${msg}\nRun \`cockpit session --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

/** The task text as the server wants it: a brief path, or an inline prompt. */
function task(flags) {
  if (flags.brief && flags.prompt) usage('give --brief or --prompt, not both');
  if (flags.prompt) return { prompt: flags.prompt };
  if (!flags.brief) usage('--brief FILE (or -) or --prompt TEXT is required');
  // The other computer cannot read a file of this one: the text goes along.
  if (onWords().length) {
    try {
      const prompt = readFileSync(flags.brief === '-' ? 0 : resolve(flags.brief), 'utf8');
      if (prompt.trim()) return { prompt };
    } catch (err) {
      usage(`cannot read --brief ${flags.brief}: ${err.message}`);
    }
    usage(`--brief ${flags.brief} is empty`);
  }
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
  if (r.queued) console.log(`  queue    ${queuedNote(r.queued)}`);
  console.log(`  link     ${r.link}`);
  console.log(`Wait for it: ${waitCommand(r)}`);
}

function printReport(r) {
  console.log(`${r.status}  ${r.title || '(untitled)'}${r.engine ? `  [${r.engine}]` : ''}`);
  console.log(`  cwd   ${r.cwd}`);
  console.log(`  link  ${r.link}`);
  if (r.queued) console.log(`  queue ${queuedNote(r.queued)}`);
  if (r.waitingFor) console.log(`  waits for the user: ${r.waitingFor}`);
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

async function list(flags, extra) {
  if (extra.length) usage(`list takes no words (got "${extra.join(' ')}"); to find a session by its text: session search`);
  const data = await callJson('/api/sessions/recent', {
    query: { status: flags.status, starred: flags.starred ? '1' : undefined, cwd: flags.cwd ? projectDir(flags.cwd) : undefined },
  });
  const sessions = data?.sessions ?? [];
  const listed = emitList({
    key: 'sessions', items: sessions, noun: 'session', json: flags.json,
    breakdown: countBy(sessions, (s) => s.status),
    line: (s) => [
      s.status.padEnd(7), s.sessionId,
      s.lastActive ? new Date(s.lastActive).toISOString().replace('T', ' ').slice(0, 16) : '-'.padEnd(16),
      s.engine, s.title || '(untitled)', `${s.cwd}${s.starred ? '  ★' : ''}`,
    ].join('  '),
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

async function search(flags, terms) {
  const files = given('session').all['changed-file'];
  if (!files && !terms.length) usage('give at least one keyword or --changed-file PATH');
  if (files && terms.length) usage('give keywords or --changed-file, not both');
  if (files && (files.length > 64 || files.some((path) => !path.trim()))) usage('give 1 to 64 non-empty file paths');
  const data = await callJson('/api/sessions/search', {
    query: { q: terms, changedFile: files, cwd: flags.cwd || files ? projectDir(flags.cwd) : undefined, since: flags.since, limit: flags.limit, offset: flags.offset },
  });
  if (files && !Array.isArray(data?.changedFiles)) usage('server does not support file search');
  const results = data?.results ?? [];
  const { results: _r, total, offset, truncated: _t, ...doc } = data ?? {};
  const day = (r) => new Date(r.lastWrite || r.updatedAt).toISOString().slice(0, 10);
  const listed = emitList({
    key: 'results', items: results, total: total ?? results.length, offset: offset ?? 0, doc,
    noun: ['session', 'sessions'], json: flags.json, long: !!flags.long,
    line: (r) => `${r.sessionId}  ${day(r)}  ${r.engine}  ${r.title || '(untitled)'}${r.cwd ? `  ${r.cwd}` : ''}`
      + (files ? `  ${r.matchCount}/${doc.changedFiles.length} files` : '')
      + `${r.snippets?.[0] ? `  … ${oneLine(r.snippets[0]).slice(0, 100)}` : ''}`,
    detail: (r) => [
      `${day(r)}  ${r.engine}  ${r.title || '(untitled)'}`,
      ...(r.cwd ? [`  cwd   ${r.cwd}`] : []),
      `  id    ${r.sessionId}`,
      ...(r.link ? [`  link  ${r.link}`] : []),
      ...(files ? [`  files ${r.matchCount}/${doc.changedFiles.length}`] : []),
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
  if (flags.message !== undefined) {
    if (!flags.message) usage('--message needs a message reference');
    if (flags.all || flags.turns !== undefined || flags.before !== undefined) {
      usage('--message cannot be combined with --all, --turns or --before');
    }
    const message = await callJson('/api/session-by-path', {
      method: 'POST', body: { ...target(sessionId, flags), messageRef: flags.message },
    });
    // Older servers ignore the selector and send a whole history page.
    if (message?.messageRef !== flags.message || typeof message.content !== 'string') {
      usage('the server did not return the requested message');
    }
    if (flags.json) printJsonDoc(message);
    else process.stdout.write(message.content);
    return;
  }
  const turns = flags.turns === undefined ? 10 : Number(flags.turns);
  if (!flags.all && (!Number.isInteger(turns) || turns < 1)) usage('--turns needs a whole number of turns, 1 or more');
  const before = flags.before === undefined ? undefined : Number(flags.before);
  if (before !== undefined && (!Number.isInteger(before) || before < 0)) usage('--before needs a turn number');
  const page = await callJson('/api/session-by-path', {
    method: 'POST',
    body: {
      ...target(sessionId, flags),
      ...(flags.all ? {} : { limit: turns }),
      ...(before !== undefined ? { beforeTurnIndex: before } : {}),
    },
  });
  const start = page?.startTurnIndex ?? 0;
  // The number `fork --turn` takes. The server says how many messages each turn has.
  const turnOf = (page?.turnSizes ?? []).flatMap((size, i) => Array(size).fill(start + i + 1));
  const messages = (page?.messages ?? []).map((m, i) => ({ ...m, turn: turnOf[i] }))
    .filter((m) => m.role !== 'system' || m.systemEvent);
  const total = page?.totalTurns ?? 0;
  if (flags.json) {
    printJsonDoc({
      sessionId, title: page?.title, engine: page?.engine,
      totalTurns: total, startTurnIndex: start, hasMore: !!page?.hasMore,
      messages: messages.map((m) => ({
        ...(m.messageRef ? { messageRef: m.messageRef } : {}),
        ...(m.turn ? { turn: m.turn } : {}), role: m.role, content: m.content, ...(m.timestamp ? { timestamp: m.timestamp } : {}),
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
    if (page?.hasMore) console.log(`  earlier: ${[cliName(), ...onWords()].map(shellWord).join(' ')} session ${sessionId} read --before ${start}`);
    let turn = null;
    for (const m of messages) {
      if (m.turn && m.turn !== turn) { turn = m.turn; console.log(`\n══ turn ${turn}`); }
      const when = m.timestamp ? ` · ${m.timestamp.replace('T', ' ').slice(0, 16)}` : '';
      console.log(`\n── ${m.role === 'system' ? 'event' : m.role}${when}`);
      if (m.content?.trim()) console.log(m.content.trim());
      for (const tc of m.toolCalls ?? []) console.log(toolLine(tc));
    }
  }
  if (messages.length === 0) process.exit(EXIT.EMPTY);
}

async function tools(sessionId, flags, extra) {
  if (extra.length) usage('tools takes filters only, use --query TEXT');
  const { ref, result, name, query } = flags;
  const filters = ['name', 'query', 'before', 'limit', 'offset'];
  if (ref !== undefined && (!ref || filters.some(k => flags[k] !== undefined))) {
    usage('--ref needs a tool reference and cannot be combined with list filters');
  }
  if (result && !ref) usage('--result requires --ref');
  for (const k of ['name', 'query']) {
    if (flags[k] !== undefined && !flags[k].trim()) usage(`--${k} needs non-empty text`);
  }
  const number = (key, min, max = Number.MAX_SAFE_INTEGER) => {
    if (flags[key] === undefined) return undefined;
    const value = Number(flags[key]);
    if (!flags[key].trim() || !Number.isSafeInteger(value) || value < min || value > max) {
      usage(`invalid --${key}, see session <id> tools --help`);
    }
    return value;
  };
  const selector = ref ? { ref, result } : {
    name, query, limit: number('limit', 1, 100), offset: number('offset', 0), before: number('before', 0),
  };
  const data = await callJson('/api/session-by-path', {
    method: 'POST', body: { ...target(sessionId, flags), tools: selector },
  });
  if (ref) {
    if (data?.toolRef !== ref) usage('the server did not return the requested tool');
    if (flags.json) printJsonDoc(data);
    else if (result && data.hasResult) process.stdout.write(typeof data.result === 'string' ? data.result : JSON.stringify(data.result));
    else if (!result) console.log(JSON.stringify(data.input, null, 2));
    if (result && !data.hasResult) process.exit(EXIT.EMPTY);
    return;
  }
  if (!Array.isArray(data?.calls)) usage('the server does not support tool search');
  const { calls, total, offset, ...doc } = data;
  const listed = emitList({
    key: 'calls', items: calls, total, offset, doc, noun: 'call', json: flags.json,
    line: c => [c.toolRef, `turn ${c.turn}`, c.timestamp ?? '-', c.name,
      c.isError || c.exitCode ? '(failed)' : '', c.preview].filter(Boolean).join('  '),
  });
  if (!listed) process.exit(EXIT.EMPTY);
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
    if (last.status === 'running') console.log(`still running — run the same wait again: ${waitCommand({ sessionId, inputId: flags.input })}`);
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
    ...(flags.queue ? { queue: true } : {}),
    ...(flags.title ? { title: flags.title } : {}),
    ...task(flags),
  };
  const receipt = await callJson('/api/sessions/delegate', { method: 'POST', body });
  if (flags.json) printJsonDoc(receipt);
  else printReceipt(receipt);
}

const setStar = (starred) => async (sessionId, flags) => {
  const res = await callJson('/api/pinned-sessions/star', {
    method: 'POST', body: { sessionId, starred, ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}) },
  });
  if (flags.json) { printJsonDoc(res); return; }
  const said = starred ? 'starred' : 'unstarred';
  console.log(`${res.changed === false ? `already ${said}` : said}  ${sessionId}  ${res.cwd}`);
};

const show = (sessionId, flags) =>
  showInWindow({ sessionId, ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}) }, sessionId, flags);

/** The body of a call on one session: its id, and the project only when the caller named it. */
const target = (sessionId, flags) => ({ sessionId, ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}) });

async function rename(sessionId, flags, words) {
  if (words.length > 1) usage(`one title — quote it (got also "${words.slice(1).join(' ')}")`);
  if (flags.default ? words.length : !words.length) usage('give the new title, or --default for the automatic one');
  const res = await callJson('/api/session-title', {
    method: 'POST', body: { ...target(sessionId, flags), customTitle: flags.default ? null : words[0] },
  });
  if (flags.json) { printJsonDoc(res); return; }
  console.log(`renamed  ${sessionId}  ${oneLine(res.title)}`);
}

async function fork(sessionId, flags) {
  const turn = flags.turn === undefined ? undefined : Number(flags.turn);
  if (turn !== undefined && (!Number.isInteger(turn) || turn < 1)) usage('--turn needs a turn number, as `read` shows it');
  if (flags.only && turn === undefined) usage('--only needs --turn N: the one turn to keep');
  const res = await callJson(`/api/session/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    body: {
      ...(flags.cwd ? { cwd: projectDir(flags.cwd) } : {}),
      ...(turn === undefined ? {} : { turn }),
      ...(flags.only ? { scope: 'single' } : {}),
    },
  });
  if (flags.json) { printJsonDoc(res); return; }
  const kept = turn === undefined ? 'the whole session' : flags.only ? `turn ${turn} only` : `up to turn ${turn}`;
  console.log(`forked  ${res.newSessionId}  (${kept} of ${sessionId})`);
}

const count = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : 'unknown');

async function context(sessionId, flags) {
  const data = await callJson('/api/session-context', { method: 'POST', body: { ...target(sessionId, flags), categories: true } });
  if (flags.json) { printJsonDoc({ sessionId, ...data }); return; }
  const { usedTokens: used, contextWindow: window } = data;
  const share = typeof used === 'number' && window ? `  (${Math.round((used / window) * 100)}%)` : '';
  console.log(`${data.engine}${data.model ? `  ${data.model}` : ''}  ${count(used)} of ${count(window)} tokens${share}`);
  if (data.capturedAt) console.log(`  as of  ${data.capturedAt}`);
  for (const c of data.categories ?? []) {
    console.log(`  ${String(c.name ?? c.id).padEnd(24)}  ${`${c.exact ? '' : '~'}${count(c.tokens)}`.padStart(10)}  ${c.itemCount} item${c.itemCount === 1 ? '' : 's'}`);
  }
}

async function prs(sessionId, flags) {
  const data = await callJson('/api/session-pull-requests', { method: 'POST', body: target(sessionId, flags) });
  const listed = emitList({
    key: 'pullRequests', items: data?.pullRequests ?? [], noun: 'pull request', json: flags.json, doc: { sessionId },
    line: (p) => `${p.url}  ${p.createdAt ? p.createdAt.slice(0, 10) : '-'.padEnd(10)}  ${p.title || '(untitled)'}`,
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

// ─── dispatch ───────────────────────────────────────────────────────────────

const COLLECTION = { delegate, list, search };
const INSTANCE = { read, tools, status, wait, stop, send, star: setStar(true), unstar: setStar(false), show, rename, fork, context, prs };

async function run() {
  const { flags, words: [first, second, ...rest] } = given('session');
  if (!first) {
    console.log(domainHelp('session'));
    process.exit(flags.help ? EXIT.OK : EXIT.USAGE);
  }
  try {
    if (COLLECTION[first]) {
      if (flags.help) { console.log(domainHelp('session')); return; }
      await COLLECTION[first](flags, [second, ...rest].filter((x) => x !== undefined));
      return;
    }
    if (!second || flags.help) { console.log(domainHelp('session')); return; }
    const verb = INSTANCE[second];
    if (!verb) usage(`unknown action "${second}" — one of ${Object.keys(INSTANCE).join(', ')}`);
    await verb(first, flags, rest);
  } catch (err) {
    failWith(`cockpit session ${COLLECTION[first] ? first : second}`, err);
  }
}

export const done = run();
