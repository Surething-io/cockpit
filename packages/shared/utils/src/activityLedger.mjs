/**
 * The activity ledger (PDR-0004 "the user can come back to it"): one line per
 * change a `cockpit` command made — who asked, what, where to see it.
 *
 *   <COCKPIT_HOME>/activity.jsonl
 *   { at, caller, command, runId?, link?, cwd? }
 *
 * Recorded at ONE place — the custom server's request entry (server.mjs) — from
 * two headers the CLI client sends: `x-cockpit-caller` (always) and
 * `x-cockpit-command` (only for a registry verb marked `writes`). So no route
 * records anything itself, a route added later is covered without a change,
 * and a request that was not a CLI write is never in it. Only answered
 * requests count (2xx); `link` is what the answer carried (`link` or
 * `data.link`), and `cwd` is read back out of it — or, when the answer names
 * no project (a browser bubble, a skill), it is the project of the agent run
 * that made the call (`x-cockpit-run-id`, resolved by `cwdOfRun` while the run
 * is live, which it is during its own tool call).
 *
 * Plain .mjs so server.mjs (no TS loader in production) and the Next route
 * that serves it (/api/activity) share one reader and one format.
 */
import { appendFile, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const ACTIVITY_FILE = 'activity.jsonl';
/**
 * Past this size the file is cut back to its newest lines that fit in half of
 * it — bounded in bytes, not lines, so long lines cannot grow it past the cap.
 */
export const MAX_BYTES = 2 * 1024 * 1024;
/** A link longer than this is not kept (it would only be a broken target). */
const MAX_LINK = 4096;
/** A response body is read for its link only while this small. */
const MAX_BODY = 256 * 1024;

const one = (v) => (Array.isArray(v) ? v[0] : v);

/** `cwd` of a Cockpit link (`/project?cwd=…`), or undefined. */
export function cwdOfLink(link) {
  if (typeof link !== 'string' || !link.startsWith('/project?')) return undefined;
  return new URLSearchParams(link.slice('/project?'.length)).get('cwd') ?? undefined;
}

/** The link an answer carries, if it is JSON with one. */
export function linkOfBody(text) {
  try {
    const body = JSON.parse(text);
    const link = typeof body?.link === 'string' ? body.link : typeof body?.data?.link === 'string' ? body.data.link : undefined;
    return link;
  } catch {
    return undefined;
  }
}

/**
 * The ledger of one data dir. `observe(req, res)` is called for every request;
 * it records the CLI writes among them once their answer is sent. `onAppend`
 * runs after each line (the server nudges the board with it); `cwdOfRun(runId)`
 * is the project of a live agent run, or undefined.
 */
export function createActivityLedger(home, { onAppend, cwdOfRun } = {}) {
  const file = join(home, ACTIVITY_FILE);
  let queue = Promise.resolve();

  const append = (entry) => {
    queue = queue.then(async () => {
      await appendFile(file, `${JSON.stringify(entry)}\n`);
      const { size } = await stat(file);
      if (size > MAX_BYTES) {
        const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
        const kept = [];
        let bytes = 0;
        for (let i = lines.length - 1; i >= 0; i--) {
          bytes += Buffer.byteLength(lines[i]) + 1;
          if (bytes > MAX_BYTES / 2) break;
          kept.push(lines[i]);
        }
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, kept.length ? `${kept.reverse().join('\n')}\n` : '');
        await rename(tmp, file);
      }
      onAppend?.(entry);
    }).catch(() => { /* the ledger never breaks a request */ });
    return queue;
  };

  const observe = (req, res) => {
    const command = one(req.headers['x-cockpit-command']);
    if (!command || req.method === 'GET' || req.method === 'HEAD') return;
    const runId = one(req.headers['x-cockpit-run-id']);
    // Asked now, while the calling run is certainly live.
    let runCwd;
    try { runCwd = runId ? cwdOfRun?.(String(runId)) || undefined : undefined; } catch { runCwd = undefined; }
    const chunks = [];
    let size = 0;
    const keep = (chunk, encoding) => {
      if (chunk == null || typeof chunk === 'function' || size > MAX_BODY) return;
      // Next writes Uint8Array views, not Buffers; a string is the only other shape.
      const buf = ArrayBuffer.isView(chunk)
        ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
      size += buf.length;
      if (size <= MAX_BODY) chunks.push(buf);
    };
    const write = res.write.bind(res);
    const end = res.end.bind(res);
    res.write = (chunk, encoding, cb) => { keep(chunk, encoding); return write(chunk, encoding, cb); };
    res.end = (chunk, encoding, cb) => { keep(chunk, encoding); return end(chunk, encoding, cb); };
    res.once('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300) return;
      const found = size <= MAX_BODY ? linkOfBody(Buffer.concat(chunks).toString('utf8')) : undefined;
      const link = found && found.length <= MAX_LINK ? found : undefined;
      const cwd = cwdOfLink(link) ?? runCwd;
      void append({
        at: Date.now(),
        caller: String(one(req.headers['x-cockpit-caller']) ?? 'unknown').slice(0, 100),
        command: String(command).slice(0, 100),
        ...(runId ? { runId: String(runId).slice(0, 100) } : {}),
        ...(link ? { link } : {}),
        ...(cwd ? { cwd } : {}),
      });
    });
  };

  return { observe, append, file };
}

/** The newest `limit` entries, newest first. A missing file is an empty ledger. */
export async function readActivity(home, limit = 200) {
  return (await readActivityPage(home, limit)).entries;
}

/** `readActivity` from the `offset`-th newest on, plus how many entries the ledger holds in all. */
export async function readActivityPage(home, limit = 200, offset = 0) {
  let text = '';
  try { text = await readFile(join(home, ACTIVITY_FILE), 'utf8'); } catch { return { entries: [], total: 0 }; }
  const entries = [];
  const lines = text.split('\n').filter(Boolean);
  for (let i = lines.length - 1 - offset; i >= 0 && entries.length < limit; i--) {
    try { entries.push(JSON.parse(lines[i])); } catch { /* a torn last line */ }
  }
  return { entries, total: lines.length };
}
