/**
 * cockpit overview — what is going on and what needs the user (PDR-0004).
 *
 *   cockpit overview [--json]          (the same as `cockpit overview list`)
 *   cockpit overview wait [--since CURSOR] [--kind K,…] [--budget SEC]
 *
 * One line per item, most urgent first, across every project: what waits for the
 * user, what failed, what finished unseen, what runs, which tasks fire next. `wait` blocks
 * until something there is news to the caller (server/overviewNews.ts).
 */
import { EXIT, callJson, exitCodeOf, failWith } from './cli/client.mjs';
import { cliName, countBy, emitList, oneLine } from './cli/list.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');

const when = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '-'.padEnd(16));

function line(i) {
  const id = i.sessionId ?? i.taskId ?? i.terminalId ?? '-';
  const title = oneLine(i.title);
  const why = [i.waitingFor, i.ending].filter(Boolean).map(oneLine).join(': ');
  return [
    i.kind.padEnd(11), id, when(i.at),
    (title.length > 80 ? `${title.slice(0, 79)}…` : title) || '(untitled)',
    i.cwd ?? (i.caller ? `asked by ${i.caller}` : ''),
    i.kind === 'waiting' && i.unread === false ? '(seen)' : '',
    why && `— ${why}`,
  ].filter(Boolean).join('  ');
}

function usage(message) {
  process.stderr.write(`cockpit overview: ${message}\n  see: cockpit overview --help\n`);
  process.exit(EXIT.USAGE);
}

async function list() {
  const [data, terminals] = await Promise.all([
    callJson('/api/overview'),
    callJson('/api/terminal/list', { method: 'POST', body: {} }),
  ]).catch((err) => failWith('cockpit overview', err));
  const items = [
    ...(data?.items ?? []),
    ...(terminals?.data ?? []).filter((t) => t.running)
      .map((t) => ({ kind: 'terminal', terminalId: t.shortId, title: t.command, ...(t.projectCwd ? { cwd: t.projectCwd } : {}) })),
  ];
  const listed = emitList({ key: 'items', items, noun: 'item', json, breakdown: countBy(items, (i) => i.kind), line });
  if (!listed) process.exit(EXIT.EMPTY);
}

/** How often to look, and how long to let a burst settle before reporting it. */
const POLL_MS = 3000;
const SETTLE_MS = 1000;
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function wait(flags) {
  const budgetMs = Number(flags.budget ?? 540) * 1000;
  if (!Number.isFinite(budgetMs) || budgetMs < 0) usage('--budget takes seconds');
  const kind = flags.kind?.split(',').map((k) => k.trim()).filter(Boolean);
  const deadline = Date.now() + budgetMs;
  let since = flags.since;
  let forgotten = false;
  let silent = false;
  /** One look; null when the server did not answer and there is time to ask again. */
  const look = async () => {
    try {
      const news = await callJson('/api/overview/news', { query: { since, kind } });
      forgotten ||= news?.forgotten === true;
      silent = false;
      return news;
    } catch (err) {
      // A restart must not end an hour's wait; a rejected request would only be rejected again.
      if (exitCodeOf(err) !== EXIT.UNREACHABLE || Date.now() >= deadline) failWith('cockpit overview wait', err);
      // Once per outage: an hour of these would bury the answer.
      if (!silent) process.stderr.write(`Cockpit does not answer (${err.message}) — retrying\n`);
      silent = true;
      return null;
    }
  };
  let news;
  for (;;) {
    news = await look();
    if (news?.items?.length && budgetMs > 0) {
      // A session that just ended is written twice in a moment, and several often
      // end together: look again from the same point and report that.
      await sleep(SETTLE_MS);
      news = (await look()) ?? news;
    }
    if (news?.items?.length) break;
    // What was told and is over (a session running again) must count when it recurs.
    if (news?.cursor) since = news.cursor;
    const left = deadline - Date.now();
    if (left <= 0) break;
    await sleep(Math.min(POLL_MS, left));
  }
  const items = news?.items ?? [];
  const cursor = news?.cursor ?? since ?? null;
  if (forgotten) process.stderr.write('note: Cockpit restarted or no longer knows this --since; what stands now is listed again\n');
  const listed = emitList({ key: 'items', items, noun: ['new item', 'new items'], json, breakdown: countBy(items, (i) => i.kind), line, doc: { cursor } });
  if (!json && cursor) {
    process.stderr.write(`next  ${[cliName(), 'overview', 'wait', '--since', cursor, ...(kind ? ['--kind', kind.join(',')] : [])].join(' ')}\n`);
  }
  if (!listed) process.exit(EXIT.EMPTY);
}

function run() {
  const flags = {};
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') continue;
    if (!a.startsWith('-')) { words.push(a); continue; }
    if (!['--since', '--kind', '--budget'].includes(a)) usage(`unknown flag ${a}`);
    const value = args[++i];
    if (!value || value.startsWith('--')) usage(`${a} needs a value`);
    flags[a.slice(2)] = value;
  }
  const verb = words[0] ?? 'list';
  if (words.length > 1 || !['list', 'wait'].includes(verb)) usage(`no such verb: "${words.join(' ')}"`);
  if (verb === 'wait') return wait(flags);
  if (Object.keys(flags).length) usage(`--${Object.keys(flags)[0]} is for \`cockpit overview wait\``);
  return list();
}

export const done = run();
