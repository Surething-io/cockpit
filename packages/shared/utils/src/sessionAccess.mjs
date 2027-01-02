/**
 * Credentials this Cockpit issued to chat sessions of other computers (PDR-0016).
 *
 * Unlike the access token, one of these belongs to a single session elsewhere, opens only
 * the endpoints src/lib/auth.ts lists for it, and ends when the user takes it back or after
 * a day without use. Only its SHA-256 is kept, so the file cannot be used to sign in.
 *
 * The request gate (server.mjs) checks them on every request while a Next route issues and
 * revokes them, so the list lives on globalThis like the access token in remoteAccess.mjs.
 * It is the truth; the file is a copy of it, read once at boot.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const SESSION_ACCESS_FILE_NAME = 'session-access.json';
/** What tells such a credential from the access token. */
export const SESSION_ACCESS_PREFIX = 'cockpit-session_';
/** Unused for this long, it is gone. */
export const SESSION_ACCESS_IDLE_MS = 24 * 60 * 60 * 1000;
/** Uses are written down at most this often: a restart must not lose a day's use. */
const SAVE_USE_EVERY_MS = 10 * 60 * 1000;
const MAX_ISSUED = 500;

/**
 * @typedef {{ id: string, hash: string, label: string, createdAt: number, lastUsedAt: number }} IssuedAccess
 * @typedef {{ file: string | null, issued: Map<string, IssuedAccess>, writing: Promise<void>, savedAt: number }} State
 */
/** @type {symbol} */
const stateKey = Symbol.for('opencockpit.sessionAccess');
/** @returns {State} */
const state = () => (globalThis[stateKey] ??= { file: null, issued: new Map(), writing: Promise.resolve(), savedAt: 0 });
const hashOf = (credential) => createHash('sha256').update(credential).digest('hex');
const live = (entry, now) => now - entry.lastUsedAt < SESSION_ACCESS_IDLE_MS;

/** Writes one after another, each the list as it is by then. */
function save() {
  const s = state();
  s.savedAt = Date.now();
  const run = s.writing.then(async () => {
    if (!s.file) return;
    const tmp = `${s.file}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(dirname(s.file), { recursive: true, mode: 0o700 });
    await writeFile(tmp, JSON.stringify([...s.issued.values()], null, 2), { mode: 0o600 });
    await rename(tmp, s.file);
  });
  s.writing = run.catch(() => {});
  return run;
}

/** Read the list of `home`; call once, before serving. A damaged file means no access. */
export async function loadSessionAccess(home) {
  const s = state();
  s.file = join(home, SESSION_ACCESS_FILE_NAME);
  s.issued.clear();
  const saved = await readFile(s.file, 'utf8').then(JSON.parse).catch(() => []);
  for (const e of Array.isArray(saved) ? saved : []) {
    if (typeof e?.id === 'string' && /^[0-9a-f]{64}$/.test(e.hash) && Number.isFinite(e.lastUsedAt)) s.issued.set(e.hash, e);
  }
}

/** A new credential. Shown once: only its hash stays here. */
export async function issueSessionAccess(label) {
  const s = state();
  const now = Date.now();
  for (const [hash, e] of s.issued) if (!live(e, now)) s.issued.delete(hash);
  if (s.issued.size >= MAX_ISSUED) throw new Error('Too many sessions of other computers have access; take some back first');
  const credential = `${SESSION_ACCESS_PREFIX}${randomBytes(32).toString('hex')}`;
  const entry = { id: randomUUID(), hash: hashOf(credential), label, createdAt: now, lastUsedAt: now };
  s.issued.set(entry.hash, entry);
  try {
    await save();
  } catch (error) {
    s.issued.delete(entry.hash);
    throw error;
  }
  return { id: entry.id, credential };
}

/** The entry a presented credential stands for, or null. Counts as a use. */
export function matchSessionAccess(credential) {
  const s = state();
  const hash = hashOf(credential);
  const entry = s.issued.get(hash);
  if (!entry) return null;
  const now = Date.now();
  if (!live(entry, now)) {
    s.issued.delete(hash);
    return null;
  }
  entry.lastUsedAt = now;
  if (now - s.savedAt > SAVE_USE_EVERY_MS) save().catch(() => {});
  return entry;
}

/** Who has access now, newest first. Never the hash. */
export function listSessionAccess() {
  const now = Date.now();
  return [...state().issued.values()].filter((e) => live(e, now))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ id, label, createdAt, lastUsedAt }) => ({ id, label, createdAt, lastUsedAt }));
}

/** End one, or all of them without an id. At once, whatever happens to the file. Returns how many. */
export async function revokeSessionAccess(id) {
  const s = state();
  let ended = 0;
  for (const [hash, e] of s.issued) {
    if (id === undefined || e.id === id) { s.issued.delete(hash); ended++; }
  }
  if (ended) await save();
  return ended;
}
