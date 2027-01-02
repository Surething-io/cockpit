/**
 * The one HTTP client of the `cockpit` CLI (ADR-0005).
 *
 * Every request a `cockpit <command>` sends to the Cockpit server leaves through
 * here — constraints/cli-one-http-client.test.ts runs every registry command and
 * checks it. One place therefore decides:
 *
 *   - where the server is: `serverPort()` (COCKPIT_PORT > server.json > 3457),
 *     always loopback;
 *   - who is calling: `x-cockpit-caller` on every request —
 *     `--as` (bin/cockpit.mjs turns it into COCKPIT_CALLER) > COCKPIT_CALLER >
 *     the agent run (COCKPIT_RUN_ID) > the process that ran us;
 *     plus `x-cockpit-run-id` when there is a run;
 *   - what happens when nothing answers: start the server in the background,
 *     once, and retry (PDR-0004). COCKPIT_NO_AUTOSTART=1 turns that off.
 *
 *   - which computer it is for: `--on NAME` sends it to the same server under
 *     /api/on/NAME, which passes it on (PDR-0016);
 *
 *   - what a missing route means: the server answered 404 with no JSON body, so
 *     it has no such endpoint — almost always a CLI newer (or older) than the
 *     server. One look at /api/version turns that into "server vX, CLI vY"
 *     (constraints/cli-names-the-version-skew.test.ts).
 *
 * Also here: `callJson` (JSON in and out, HttpError on non-2xx), the exit code
 * an error stands for, and `printJsonDoc` (every `--json` document carries
 * OUTPUT_VERSION).
 *
 * Transport is node:http, not fetch: undici gives up on a response after 300 s
 * of silence, and some requests legitimately wait longer (`secret` waits for
 * the user). `cockpitFetch` still returns a fetch-shaped response and fails the
 * way fetch fails — a TypeError whose `cause` carries the socket error code, a
 * rejection with `signal.reason` on abort — so callers written against fetch
 * keep their error handling.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverPort } from '../cockpitHome.mjs';
import { OUTPUT_VERSION } from './registry.mjs';

/** Exit codes every command uses (PDR-0004). */
export const EXIT = Object.freeze({ OK: 0, EMPTY: 1, USAGE: 2, UNREACHABLE: 3 });

export function serverBase() {
  return `http://localhost:${serverPort()}`;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'pwsh', 'powershell', 'cmd', 'node', 'env', 'timeout', 'xargs']);

let guessed;
/**
 * The program that ran us, skipping shells and wrappers: an agent runs a
 * command through a shell, so the interesting name is a hop or two up.
 */
function guessCaller() {
  if (guessed !== undefined) return guessed;
  guessed = 'cli';
  if (process.platform === 'win32') return guessed;
  let pid = process.ppid;
  for (let hop = 0; hop < 4 && pid > 1; hop++) {
    let line;
    try {
      line = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 }).trim();
    } catch {
      break;
    }
    const m = line.match(/^(\d+)\s+(.+)$/);
    if (!m) break;
    const name = basename(m[2]).replace(/^-/, '').toLowerCase();
    if (!SHELLS.has(name)) { guessed = name; break; }
    pid = Number(m[1]);
  }
  return guessed;
}

/** Who is calling — never empty. */
export function callerName() {
  const fromEnv = process.env.COCKPIT_CALLER?.trim();
  if (fromEnv) return fromEnv;
  if (process.env.COCKPIT_RUN_ID) return `run:${process.env.COCKPIT_RUN_ID}`;
  return guessCaller();
}

let command = null;
/**
 * The registry verb this run executes, when it is one that changes something
 * (set by the dispatcher from the registry's `writes`). Sent as
 * `x-cockpit-command`, it is what puts the change on the activity ledger
 * (packages/shared/utils/src/activityLedger.mjs) — the server records nothing
 * the CLI did not name.
 */
export function setWriteCommand(name) {
  command = name;
}

let on = null;
/** `--on NAME`: from now on every request is for that computer (set by the dispatcher). */
export function setOn(name) {
  on = name;
}

/** The words that repeat `--on` in a command printed for the caller; none for this computer. */
export function onWords() {
  return on ? ['--on', on] : [];
}

/** A full path, on whichever system the other computer runs. */
const FULL_PATH = /^(?:\/|[A-Za-z]:[\\/])/;

/**
 * The current directory as the caller named it. `process.cwd()` is the
 * resolved path (`/private/tmp/x` on macOS for `/tmp/x`, the target of any
 * symlinked checkout), but Cockpit keys a project by the path it was opened
 * with — the shell's logical `$PWD`. So `$PWD` wins whenever it is the same
 * directory; a stale one (a non-shell parent that changed cwd) is ignored.
 */
export function logicalCwd() {
  const real = process.cwd();
  const pwd = process.env.PWD;
  if (pwd && isAbsolute(pwd) && pwd !== real) {
    try {
      if (realpathSync(pwd) === realpathSync(real)) return pwd;
    } catch { /* gone or unreadable: fall back to the real path */ }
  }
  return real;
}

/**
 * The project a command acts on: `--cwd` (relative to the logical cwd), else
 * the Cockpit session's own directory (`COCKPIT_CWD` — a `cd` this turn made
 * must not move it), else the logical cwd. Every domain that takes `--cwd`
 * resolves it here. With `--on` it is a path of the other computer: nothing here can
 * stand in for it or complete it.
 */
export function projectDir(given) {
  if (on) {
    if (typeof given === 'string' && FULL_PATH.test(given)) return given;
    process.stderr.write(`cockpit: --on ${on} needs --cwd with a full path on that computer; nothing was run\n`);
    process.exit(EXIT.USAGE);
  }
  if (typeof given === 'string' && given) return resolve(logicalCwd(), given);
  return resolve(logicalCwd(), process.env.COCKPIT_CWD || '.');
}

/** The headers every request carries. */
export function cockpitHeaders(extra = {}) {
  const h = { 'x-cockpit-caller': callerName(), ...extra };
  if (command) h['x-cockpit-command'] = command;
  if (process.env.COCKPIT_RUN_ID) h['x-cockpit-run-id'] = process.env.COCKPIT_RUN_ID;
  return h;
}

/** A fetch-shaped response over a fully read body. */
function toResponse(status, statusText, rawHeaders, buf) {
  const headers = new Map(Object.entries(rawHeaders).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null, has: (name) => headers.has(String(name).toLowerCase()) },
    text: async () => buf.toString('utf8'),
    json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

let link = null;
/**
 * Every `link` a JSON response carries, at any depth, made absolute — the
 * server answers root-relative (`/project?cwd=…`: it cannot know which host the
 * caller reached it by), and whatever a module prints must open as printed
 * (constraints/cli-links-open-as-printed.test.ts). Done here, where every
 * response enters, so no command has to remember it. Also remembers the board
 * link (`link`, or `data.link`) so the dispatcher can print it for a command
 * that changed something (bin/cli/output.mjs) whichever module made the request.
 */
function settleLinks(type, buf) {
  // Cheap test first: most bodies (code graphs, transcripts) carry no link.
  if (!/\bjson\b/i.test(String(type ?? '')) || !buf.includes('"link"')) return buf;
  let body;
  try { body = JSON.parse(buf.toString('utf8')); } catch { return buf; /* not ours to judge */ }
  let changed = false;
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      // A tool's recorded payload can itself have a "link" field. Preserve it verbatim.
      if (v === body && body.toolRef && (k === 'input' || k === 'result')) continue;
      if (k === 'link' && typeof x === 'string' && x.startsWith('/') && !x.startsWith('//')) {
        v[k] = `${serverBase()}${x}`;
        changed = true;
      } else walk(x);
    }
  };
  walk(body);
  const found = typeof body?.link === 'string' ? body.link
    : typeof body?.data?.link === 'string' ? body.data.link : null;
  if (found) link = found;
  return changed ? Buffer.from(JSON.stringify(body), 'utf8') : buf;
}

/** The last board link a response carried, or null. */
export function lastLink() {
  return link;
}

function once(path, init) {
  return new Promise((resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted) { reject(signal.reason); return; }
    const body = init.body == null ? null : Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body));
    const headers = cockpitHeaders(init.headers ?? {});
    if (body) headers['content-length'] = String(body.length);
    const req = httpRequest({
      host: 'localhost',
      port: serverPort(),
      path,
      method: init.method ?? 'GET',
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        signal?.removeEventListener('abort', onAbort);
        const buf = settleLinks(res.headers['content-type'], Buffer.concat(chunks));
        resolve(toResponse(res.statusCode ?? 0, res.statusMessage ?? '', res.headers, buf));
      });
      res.on('error', fail);
    });
    function fail(err) {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) { reject(signal.reason); return; }
      reject(Object.assign(new TypeError('fetch failed'), { cause: err }));
    }
    function onAbort() {
      req.destroy();
      reject(signal.reason);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', fail);
    req.end(body ?? undefined);
  });
}

const UNREACHABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOTFOUND']);
/**
 * Errors that mean the request never left: no connection was made. Only these
 * start a server and retry. A reset arrives after the request may have been
 * handled — re-sending a delegate or a secret request would do it twice, and a
 * server that just died is not one to restart behind the user's back.
 */
const NEVER_SENT = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENOTFOUND']);

/** True when `err` (from cockpitFetch's transport) means nothing was sent. */
export function neverSent(err) {
  return err instanceof TypeError && NEVER_SENT.has(err?.cause?.code);
}
let startAttempted = false;
/**
 * A server answered this process. When it is gone later — during a long `wait`,
 * say — someone stopped or is restarting it: not ours to bring back.
 */
let answered = false;

/**
 * Start a background server for this data dir, once per process. Progress goes
 * to stderr so stdout stays the command's own output.
 */
async function startServer() {
  if (startAttempted || answered || process.env.COCKPIT_NO_AUTOSTART === '1') return false;
  startAttempted = true;
  process.stderr.write(`cockpit: no server on port ${serverPort()} — starting one in the background…\n`);
  const svc = await import('../cock-service.mjs');
  const log = console.log;
  console.log = (...a) => process.stderr.write(`${a.join(' ')}\n`);
  try {
    return (await svc.start({ quiet: true })) === 0;
  } finally {
    console.log = log;
  }
}

let helpOnly = false;
/**
 * The command line asked for `--help` / `-h` (set by the dispatcher). From then
 * on this client sends no request that could change anything: a domain that
 * forgot to handle the flag fails here instead of acting — `browser <id> close
 * --help` used to close the tab. Reads still go out (a bubble's help shows its
 * status). See constraints/cli-help-never-acts.test.ts.
 */
export function setHelpOnly() {
  helpOnly = true;
}

/**
 * fetch(), aimed at the Cockpit server. `path` starts with `/api/…`.
 * Takes `method`, `headers`, `body` (string / Buffer) and `signal`.
 */
export async function cockpitFetch(path, init = {}) {
  if (helpOnly && (init.method ?? 'GET') !== 'GET') {
    throw new Error(`--help was given, so ${path} was not called; run the command without --help to do it`);
  }
  if (on) path = `/api/on/${encodeURIComponent(on)}${path}`;
  let res;
  try {
    res = await once(path, init);
  } catch (err) {
    if (!neverSent(err)) throw err;
    if (!(await startServer())) throw err;
    res = await once(path, init);
  }
  answered = true;
  return isMissingRoute(res) ? explainMissingRoute(path, res) : res;
}

/** This CLI's own version — the package it ships in. */
export function cliVersion() {
  try {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? '';
  } catch {
    return '';
  }
}

/**
 * A 404 the application did not write: every API error carries a JSON body
 * (`{error, tag}`), so a 404 without one is the framework saying "no such
 * route".
 */
function isMissingRoute(res) {
  return res.status === 404 && !/\bjson\b/i.test(res.headers.get('content-type') ?? '');
}

/**
 * Replace a missing-route 404 with a JSON one that names both versions, so
 * every caller — callJson or a raw cockpitFetch — reports the real cause.
 */
async function explainMissingRoute(path, res) {
  let server = '';
  try {
    const v = await once('/api/version', { signal: AbortSignal.timeout(2000) });
    if (v.ok) server = (await v.json())?.version ?? '';
  } catch { /* the version stays unknown */ }
  const cli = cliVersion();
  const endpoint = path.split('?')[0];
  const error = server && cli && server !== cli
    ? `the Cockpit server (v${server}) has no ${endpoint}; this CLI is v${cli}. `
      + `Restart or update the server (cockpit restart / cockpit update) so both run the same version`
    : `the Cockpit server${server ? ` (v${server})` : ''} has no ${endpoint}${cli ? `; this CLI is v${cli}` : ''}`;
  const body = Buffer.from(JSON.stringify({ error, tag: 'VersionSkew', server: server || null, cli: cli || null }));
  return toResponse(404, res.statusText, { 'content-type': 'application/json' }, body);
}

/** True when `err` means no server answered (after any auto-start). */
export function isUnreachable(err) {
  return err instanceof TypeError && UNREACHABLE.has(err?.cause?.code);
}


/** A request the server answered with a non-2xx status. */
export class HttpError extends Error {
  constructor(status, data) {
    super(data?.error ? `${data.error}${data.tag ? ` (${data.tag})` : ''}` : `HTTP ${status}`);
    this.status = status;
    this.data = data;
  }
}

/**
 * JSON in, JSON out. `query` values may be arrays (repeated keys); empty
 * values are left out. Resolves to the parsed body; rejects with HttpError on a
 * non-2xx answer, or with fetch's TypeError when nothing answers.
 */
export async function callJson(path, { method = 'GET', query, body, signal } = {}) {
  let url = path;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      for (const item of Array.isArray(v) ? v : [v]) {
        if (item === undefined || item === null || item === '' || item === false) continue;
        params.append(k, String(item));
      }
    }
    const qs = params.toString();
    if (qs) url += `${url.includes('?') ? '&' : '?'}${qs}`;
  }
  const res = await cockpitFetch(url, {
    method,
    signal,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text.slice(0, 500) }; }
  if (!res.ok) throw new HttpError(res.status, data);
  return data;
}

/** The exit code a non-2xx HTTP status stands for: 4xx → 2, anything else → 3. */
export function exitCodeForStatus(status) {
  return status >= 400 && status < 500 ? EXIT.USAGE : EXIT.UNREACHABLE;
}

/** The exit code an error from callJson / cockpitFetch stands for. */
export function exitCodeOf(err) {
  if (err instanceof HttpError) return exitCodeForStatus(err.status);
  return EXIT.UNREACHABLE;
}

/** Print an error from callJson / cockpitFetch on stderr and exit with its code. */
export function failWith(prefix, err) {
  const msg = err instanceof HttpError
    ? err.message
    : isUnreachable(err)
      ? `Cockpit is not reachable at ${serverBase()} and could not be started`
      : err?.message ?? String(err);
  process.stderr.write(`${prefix}: ${msg}\n`);
  process.exit(exitCodeOf(err));
}

/** One `--json` document: the output version first, then the payload's fields. */
export function printJsonDoc(payload) {
  process.stdout.write(`${JSON.stringify({ version: OUTPUT_VERSION, ...payload })}\n`);
}
