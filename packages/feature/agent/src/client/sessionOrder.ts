/**
 * sessionOrder — the display order every "recent sessions" list uses.
 *
 * The feed arrives sorted by `lastActive` alone (the server sorts and then
 * slices the top 20 in getGlobalSessionsSnapshot), which buries the two rows
 * that are actually asking for attention: the run that is still going and the
 * run that finished while you were elsewhere. So the lists group by status
 * first — running, then done-but-unread, then everything else — and keep
 * newest-first inside each group. Running leads because it is the live state
 * of the list: a run that ends drops into the unread group right below it,
 * so the two attention groups read top-down as "still going, just finished".
 *
 * Used by every cross-project list: the recent-sessions board, /m, and the
 * session column's All scope (feature-workspace).
 *
 * This is presentation only. It reorders what was received; the server already
 * appends running/unread sessions that fall outside its top-20 slice (a long run
 * keeps its start-time `lastActive`, so it can drop out while still running).
 *
 * Kept dependency-free (no React, no sibling imports) so /m can use it without
 * pulling the desktop row components into the mobile bundle.
 */

interface OrderableSession {
  status?: string;
  lastActive: number;
}

/** loading → unread → the rest. */
const statusRank = (status?: string): number =>
  status === 'loading' ? 0 : status === 'unread' ? 1 : 2;

export type SessionSectionId = 'running' | 'unread' | 'recent';

const SECTION_IDS: readonly SessionSectionId[] = ['running', 'unread', 'recent'];

/** The display order cut at its status boundaries; empty sections are left out. */
export function sectionSessionsByStatus<T extends OrderableSession>(
  sessions: readonly T[],
): { id: SessionSectionId; items: T[] }[] {
  const sorted = sortSessionsForDisplay(sessions);
  return SECTION_IDS
    .map((id, rank) => ({ id, items: sorted.filter((session) => statusRank(session.status) === rank) }))
    .filter((section) => section.items.length > 0);
}

/** Returns a new array; the input (a WS payload / fetch result) is never mutated. */
export function sortSessionsForDisplay<T extends OrderableSession>(sessions: readonly T[]): T[] {
  return [...sessions].sort(
    (a, b) => statusRank(a.status) - statusRank(b.status) || b.lastActive - a.lastActive,
  );
}
