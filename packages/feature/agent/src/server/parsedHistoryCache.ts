/**
 * Parsed-history memo for windowed transcript reads (/api/session-by-path).
 *
 * Why: a window read returns ten turns but used to parse the whole transcript to
 * find them — JSON-decode every line, convert, then hash every message for the
 * window proofs. That cost tracks file size, not page size (an 86 MB session
 * paid ~0.5 s per read, on the server's one thread), and every scroll-up page
 * and every concurrent open paid it again.
 *
 * What is memoized is the parse result plus its HistoryProjection — exactly
 * what `historyWindow` used to recompute on each call — so a hit returns the
 * same window the uncached path would.
 *
 * Validity rests on the `stamp`, which callers build from the logical
 * transcript's file identities (ino + size + mtime of stash and current, see
 * logicalTranscript.ts) and its coordinate epoch. The same identity is what
 * `ifFingerprint` → `notModified` already trusts; managed rewrites replace the
 * file (new inode) and advance the generation inside the epoch.
 *
 * Shape: one slot per transcript path, replaced when the stamp moves, so a
 * growing session never piles up stale versions. A slot holds the in-flight
 * promise, which makes concurrent reads of one version share a single parse.
 * Failures are not retained. Bounded by slot count and by summed transcript
 * bytes (a cheap proxy for retained heap); a transcript over the byte budget is
 * still shared while in flight, then dropped.
 *
 * Pinned to globalThis: the WS server realm and the Next route realm must not
 * each grow their own copy (same rationale as transcriptIndexLive).
 *
 * Resume: a running session's file changes with every line written, so its
 * stamp moves on almost every read. A parse may hand back a `resume` (see
 * incrementalTranscript.ts); the next version of the same key AND coordinate
 * epoch receives it, so it reads only what was appended. A new epoch (topology
 * change, managed rewrite) or a failed parse starts over. The resume lives in
 * the slot, under the same slot and byte budget as the parse itself.
 */
import type { ChatMessage } from './api/session/transcriptParsers';
import { historyProjection, type HistoryProjection } from './historyWindow';

const MAX_SLOTS = 8;
const MAX_BYTES = 256 * 1024 * 1024;

export interface ParsedHistory<T> {
  parsed: T;
  projection: HistoryProjection;
}

interface Slot {
  stamp: string;
  epoch: string;
  bytes: number;
  promise: Promise<ParsedHistory<unknown>>;
  /** Set once the parse resolves, if it returned one. */
  resume?: unknown;
}

const shared = globalThis as unknown as { __cockpitParsedHistory?: Map<string, Slot> };
const slots = shared.__cockpitParsedHistory ?? (shared.__cockpitParsedHistory = new Map());

function evict(): void {
  let bytes = 0;
  for (const slot of slots.values()) bytes += slot.bytes;
  // Map order is recency order (hits re-insert), so the first key is the oldest.
  for (const [key, slot] of slots) {
    if (slots.size <= MAX_SLOTS && bytes <= MAX_BYTES) break;
    slots.delete(key);
    bytes -= slot.bytes;
  }
}

/**
 * Parse once per (path, stamp). `key: null` bypasses the memo entirely, for
 * sources whose content is not determined by their file identity.
 *
 * `parse` receives the previous version's resume (or undefined) and may return
 * one for the next version — see the header.
 */
export function memoParsedHistory<T extends { messages: ChatMessage[] }>(
  key: string | null,
  stamp: string,
  bytes: number,
  coordinateEpoch: string,
  parse: (resume: unknown) => Promise<{ parsed: T; resume?: unknown }>,
): Promise<ParsedHistory<T>> {
  const project = (parsed: T) => ({ parsed, projection: historyProjection(parsed.messages, coordinateEpoch) });
  if (key === null) return parse(undefined).then(({ parsed }) => project(parsed));
  const hit = slots.get(key);
  if (hit && hit.stamp === stamp) {
    slots.delete(key);
    slots.set(key, hit);
    return hit.promise as Promise<ParsedHistory<T>>;
  }
  // Resume from the version this one replaces, once it has finished — never
  // from a failed parse or across epochs.
  const prior = hit && hit.epoch === coordinateEpoch
    ? hit.promise.then(() => hit.resume, () => undefined)
    : Promise.resolve(undefined);
  const slot = { stamp, epoch: coordinateEpoch, bytes } as Slot;
  const promise = prior.then((resume: unknown) => parse(resume)).then((result: { parsed: T; resume?: unknown }) => {
    slot.resume = result.resume;
    return project(result.parsed);
  });
  slot.promise = promise;
  slots.delete(key);
  slots.set(key, slot);
  promise.then(() => {
    // Over budget on its own: shared while in flight, never retained (and never
    // allowed to push every smaller session out first).
    if (bytes > MAX_BYTES && slots.get(key) === slot) slots.delete(key);
    evict();
  }, () => {
    // Only drop our own slot: a newer stamp may already have replaced it.
    if (slots.get(key) === slot) slots.delete(key);
  });
  return promise;
}

/** Test hook: forget everything. */
export function clearParsedHistory(): void {
  slots.clear();
}
