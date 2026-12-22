/**
 * cockpit task — scheduled tasks (PDR-0004, PDR-0006).
 *
 *   cockpit task list [--cwd DIR] [--long]
 *   cockpit task add (--in 10m | --every 30m | --cron "0 9 * * *") (--prompt TEXT | --file PATH)
 *                    [--engine E] [--model M] [--cwd DIR] [--session ID] [--no-history]
 *                    [--active 09:00-18:00] [--start ISO] [--timezone ZONE]
 *   cockpit task <id> show
 *   cockpit task <id> pause | resume | run | read | rm
 *   cockpit task <id> edit [the add flags to change] [--no-history | --with-history]
 *                          [--session ID [--cwd DIR]]
 *
 * A task is one session and one schedule. It either continues a session
 * (`--session`, as one made from a chat tab does) or runs in one of its own,
 * started at its first fire — what a caller outside Cockpit gets. An own
 * session has no engine to inherit, so `--engine` is required then. Engine and
 * model belong to the session — a run uses the model its session records — so
 * `edit` changes them only by moving the task to another session.
 *
 * A session is the container a task's runs land in, and any session can host
 * any number of tasks. `edit --session ID` moves a task onto an existing one
 * (its project and engine come with it; the server looks them up).
 *
 * `--no-history` turns on the session's "No history context" toggle: each run
 * is sent without the earlier turns, while the transcript keeps them all.
 *
 * Every call goes through bin/cli/client.mjs; the dispatcher adds the `--json`
 * envelope and the board link (bin/cli/output.mjs).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXIT, callJson, failWith, projectDir } from './cli/client.mjs';
import { countBy, emitList, oneLine } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';

const ENDPOINT = '/api/scheduled-tasks';

// ── args ─────────────────────────────────────────────────────────────────────

const BOOLEAN = new Set(['json', 'help', 'long', 'no-history', 'with-history']);

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const key = a.slice(2, eq > 0 ? eq : undefined);
    if (eq > 0) flags[key] = a.slice(eq + 1);
    else if (BOOLEAN.has(key)) flags[key] = true;
    else flags[key] = argv[++i];
  }
  return { pos, flags };
}

function usage(msg) {
  process.stderr.write(`cockpit task: ${msg}\n  see: cockpit task --help\n`);
  process.exit(EXIT.USAGE);
}

/** "10m" / "2h" / "1d" / "45" → minutes. */
function minutes(text, flag) {
  const m = /^(\d+(?:\.\d+)?)\s*([mhd]?)$/i.exec(String(text ?? '').trim());
  if (!m) usage(`--${flag} takes a duration like 10m, 2h or 1d`);
  const n = Number(m[1]) * ({ '': 1, m: 1, h: 60, d: 1440 })[m[2].toLowerCase()];
  if (!(n > 0)) usage(`--${flag} must be more than zero`);
  return Math.round(n);
}

/** The schedule and source fields the flags name — only those given. */
function fieldsFrom(flags, { required }) {
  const out = {};
  const whens = ['in', 'every', 'cron'].filter((k) => flags[k] !== undefined);
  if (whens.length > 1) usage('pass one of --in / --every / --cron');
  if (required && whens.length === 0) usage('when should it run? pass --in, --every or --cron');
  if (flags.in !== undefined) Object.assign(out, { type: 'once', delayMinutes: minutes(flags.in, 'in') });
  if (flags.every !== undefined) Object.assign(out, { type: 'interval', intervalMinutes: minutes(flags.every, 'every') });
  if (flags.cron !== undefined) Object.assign(out, { type: 'cron', cron: String(flags.cron) });

  if ('timezone' in flags) {
    if (!flags.timezone?.trim() || flags.timezone.startsWith('--')) usage('--timezone needs an IANA name or local');
    if (out.type && out.type !== 'cron') usage('--timezone only applies to --cron');
    out.timeZone = flags.timezone === 'local' ? null : flags.timezone.trim();
  }

  if (flags.active !== undefined) {
    const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(String(flags.active));
    if (!m) usage('--active takes a range like 09:00-18:00');
    Object.assign(out, { activeFrom: m[1].padStart(5, '0'), activeTo: m[2].padStart(5, '0') });
  }
  if (flags.start !== undefined) {
    const t = Date.parse(String(flags.start));
    if (Number.isNaN(t)) usage('--start takes a date-time, e.g. 2026-12-21T09:00');
    out.startAt = t;
  }
  if ((out.activeFrom || out.startAt) && out.type && out.type !== 'interval') usage('--active and --start only apply to --every');

  if (flags.prompt !== undefined && flags.file !== undefined) usage('pass --prompt or --file, not both');
  if (required && flags.prompt === undefined && flags.file === undefined) usage('what should it do? pass --prompt or --file');
  if (flags.prompt !== undefined) {
    if (!String(flags.prompt).trim()) usage('--prompt is empty');
    Object.assign(out, { message: String(flags.prompt) });
  }
  if (flags.file !== undefined) {
    const file = resolve(String(flags.file));
    try { readFileSync(file); } catch { usage(`cannot read ${file}`); }
    Object.assign(out, { taskFile: file });
  }
  if (flags.model !== undefined) out.model = String(flags.model);
  return out;
}

// ── output ───────────────────────────────────────────────────────────────────

/** 120 → "2h", 1440 → "1d", 45 → "45m". */
function span(min) {
  if (min % 1440 === 0) return `${min / 1440}d`;
  if (min % 60 === 0) return `${min / 60}h`;
  return `${min}m`;
}

function schedule(t) {
  if (t.type === 'once') return `once, ${span(t.delayMinutes)} after creation`;
  if (t.type === 'cron') return ['cron', t.cron, t.timeZone].filter(Boolean).join(' ');
  const window = t.activeFrom && t.activeTo ? ` (${t.activeFrom}-${t.activeTo})` : '';
  return `every ${span(t.intervalMinutes)}${window}`;
}

function state(t) {
  if (t.firingSince) return 'running';
  if (t.completed) return 'done';
  if (t.paused) return 'paused';
  return 'scheduled';
}

function when(ms, timeZone) {
  return ms ? new Date(ms).toLocaleString(undefined, { timeZone }) : '-';
}

function taskWhat(t) {
  return t.taskFile ? `file ${t.taskFile}` : oneLine(t.message).slice(0, 80);
}

function taskDetail(t) {
  return [
    `${t.id}  ${state(t)}${t.unread ? ' · unread' : ''}  ${schedule(t)}`,
    `  what:     ${t.taskFile ? `file ${t.taskFile}` : oneLine(t.message)}`,
    `  project:  ${t.cwd}`,
    `  engine:   ${t.engine ?? 'claude'}${t.model ? ` (${t.model})` : ''}   session ${t.sessionId}${t.noHistory ? ' · no history context' : ''}`,
    `  next:     ${state(t) === 'scheduled' ? when(t.nextFireTime, t.timeZone) : '-'}   last: ${t.lastFiredAt ? `${when(t.lastFiredAt, t.timeZone)} ${t.lastResult ?? ''}` : 'never'}`,
  ].join('\n');
}

/** The `--no-history` / `--with-history` choice, or undefined when neither is given. */
function historyFlag(flags) {
  if (flags['no-history'] && flags['with-history']) usage('pass --no-history or --with-history, not both');
  if (flags['no-history']) return { noHistory: true };
  if (flags['with-history']) return { noHistory: false };
  return {};
}

function printTask(t) {
  console.log(taskDetail(t));
}

// ── commands ─────────────────────────────────────────────────────────────────

const call = (method, body) => callJson(ENDPOINT, { method, body }).catch((err) => failWith('cockpit task', err));

/** One task by id: its settings, then the prompt in full as the next run sends it. */
async function show(id, flags) {
  const data = await call('GET');
  const task = (data?.tasks ?? []).find((t) => t.id === id);
  if (!task) {
    // Not seen in the list: exit 1 like an empty list, never "does not exist".
    if (flags.json) process.stdout.write(`${JSON.stringify({ id, task: null })}\n`);
    else process.stderr.write(`# no task ${id}; ids are printed by: cockpit task list\n`);
    process.exit(EXIT.EMPTY);
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ id, task })}\n`);
    return;
  }
  console.log(taskDetail(task));
  console.log('  prompt:');
  for (const line of String(task.resolvedPrompt ?? task.message ?? '').split('\n')) console.log(`    ${line}`);
}

async function list(flags) {
  const data = await call('GET');
  const cwd = flags.cwd ? projectDir(String(flags.cwd)) : null;
  const tasks = (data?.tasks ?? []).filter((t) => !cwd || t.cwd === cwd);
  const listed = emitList({
    key: 'tasks', items: tasks, noun: 'task', json: flags.json, long: !!flags.long,
    breakdown: countBy(tasks, state),
    line: (t) => `${t.id}  ${state(t)}${t.unread ? ' · unread' : ''}  ${schedule(t)}  ${taskWhat(t)}`,
    detail: taskDetail,
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

/** Project and engine of the session a task continues. */
async function sessionOf(id, cwd) {
  const r = await callJson('/api/sessions/status', { query: { sessionId: id, cwd } })
    .catch((err) => failWith('cockpit task', err));
  return { cwd: r.cwd, engine: r.engine ?? undefined };
}

async function add(flags) {
  const fields = fieldsFrom(flags, { required: true });
  let cwd = projectDir(flags.cwd === undefined ? undefined : String(flags.cwd));
  let engine = flags.engine;
  const sessionId = flags.session;
  if (sessionId) {
    const s = await sessionOf(String(sessionId), flags.cwd ? cwd : undefined);
    cwd = s.cwd;
    engine = engine ?? s.engine;
  } else if (!engine) {
    usage('a task with a session of its own needs --engine (or continue one with --session)');
  }
  if (flags['with-history']) usage('--with-history only changes a task (edit); a new session has history by default');
  const data = await call('POST', { ...fields, cwd, engine, ...(sessionId ? { sessionId } : {}), ...historyFlag(flags) });
  report('scheduled', data?.task, flags, data?.link);
}

async function patch(id, action, flags, fields) {
  const data = await call('PATCH', { id, action, ...(fields ? { fields } : {}) });
  report(action, data?.task, flags, data?.link, id);
}

function report(what, task, flags, link, id = task?.id) {
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ id, done: what, ...(task ? { task } : {}), ...(link ? { link } : {}) })}\n`);
    return;
  }
  if (task) printTask(task);
  else console.log(`${id}  ${what}`);
}

const PATCH_VERBS = { pause: 'pause', resume: 'resume', run: 'trigger', read: 'markRead' };

async function run() {
  const { pos, flags } = parse(process.argv.slice(2));
  if (flags.help || pos.length === 0) {
    process.stdout.write(`${domainHelp('task')}\n`);
    process.exit(pos.length || flags.help ? EXIT.OK : EXIT.USAGE);
  }
  const [first, verb] = pos;
  if (first === 'list') return list(flags);
  if (first === 'add') return add(flags);
  if (!verb) usage(`what to do with ${first}? show | pause | resume | run | read | edit | rm`);
  if (verb === 'show') return show(first, flags);
  if (PATCH_VERBS[verb]) return patch(first, PATCH_VERBS[verb], flags);
  if (verb === 'edit') {
    const fields = { ...fieldsFrom(flags, { required: false }), ...historyFlag(flags) };
    // Engine and model are the session's: only a fresh one is started on them.
    if (flags.engine !== undefined || flags.model !== undefined) {
      usage('engine and model are the session\'s; to run elsewhere, move it with --session ID');
    }
    if ('session' in flags) {
      if (typeof flags.session !== 'string' || !flags.session) usage('--session needs a session id');
      fields.sessionId = flags.session;
      // Only to tell apart an id found in more than one project.
      if (flags.cwd !== undefined) fields.cwd = projectDir(String(flags.cwd));
    }
    if (Object.keys(fields).length === 0) usage('nothing to change: pass the add flags to change');
    return patch(first, 'update', flags, fields);
  }
  if (verb === 'rm') {
    const data = await call('DELETE', { id: first });
    return report('removed', null, flags, data?.link, first);
  }
  usage(`unknown verb "${verb}"`);
}

export const done = run();
