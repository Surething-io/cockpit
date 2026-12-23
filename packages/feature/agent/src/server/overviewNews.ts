/**
 * What in the overview is news to a caller (`cockpit overview wait`).
 *
 * There is no event log: news is the difference between what needs the user now
 * and what the caller was already told. That is kept here per cursor, a short
 * word the caller hands back. So nothing that happens between two calls is
 * lost, and something the user dealt with meanwhile is not reported at all.
 *
 * A cursor this server does not know (it restarted, or the cursor is very old)
 * counts as "told nothing": the caller may hear something twice, never miss it.
 */
import { createHash } from 'crypto';
import type { OverviewItem } from './api/overview';

/** What a user would want to hear about. Running sessions and coming tasks are not news. */
export const NEWS_KINDS = ['waiting', 'failed', 'task-failed', 'finished', 'stopped', 'unknown'] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];
const isNews = (item: OverviewItem) => (NEWS_KINDS as readonly string[]).includes(item.kind)
  // Seen: the user opened it, and needs nobody to point it out.
  && item.unread !== false;

const MAX_CURSORS = 500;
const g = globalThis as unknown as { __cockpitNewsCursors?: Map<string, readonly string[]> };
/** cursor → keys of the items its holder was told about; oldest use first. */
const cursors: Map<string, readonly string[]> = g.__cockpitNewsCursors ?? (g.__cockpitNewsCursors = new Map());

/** One occurrence: the same session ending again is another one (`at` moves when a run starts and ends). */
const keyOf = (i: OverviewItem) => JSON.stringify([i.kind, i.waitingFor, i.sessionId ?? i.taskId, i.requestId ?? i.at]);

export interface News {
  items: OverviewItem[];
  cursor: string;
  /** `since` was given but is not known here: everything current is listed. */
  forgotten: boolean;
}

export function newsSince(current: readonly OverviewItem[], since: string | null, kinds: readonly NewsKind[] = NEWS_KINDS): News {
  const told = since ? cursors.get(since) : undefined;
  const known = new Set(told);
  const candidates = current.filter(isNews);
  const items = candidates.filter((i) => (kinds as readonly string[]).includes(i.kind) && !known.has(keyOf(i)));
  const reported = new Set(items);
  // Only what was told and still stands, plus what is told now: news of a kind
  // not asked for stays news.
  const keys = candidates.filter((i) => reported.has(i) || known.has(keyOf(i))).map(keyOf).sort();
  const cursor = createHash('sha256').update(keys.join('\n')).digest('hex').slice(0, 8);
  if (since && told) { cursors.delete(since); cursors.set(since, told); }
  cursors.delete(cursor);
  cursors.set(cursor, keys);
  for (const old of cursors.keys()) {
    if (cursors.size <= MAX_CURSORS) break;
    cursors.delete(old);
  }
  return { items, cursor, forgotten: !!since && !told };
}
