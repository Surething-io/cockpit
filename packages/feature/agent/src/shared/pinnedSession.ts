import { inOrder } from '@cockpit/shared-utils/listOrder';

/** Global-state message: the favorites changed, by a window or a `cockpit session` command. */
export const PINNED_SESSIONS_MESSAGE = 'pinned-sessions-changed';

/** A favorite owns membership/order; its displayed title comes from the session. */
export interface PinnedSession {
  sessionId: string;
  cwd: string;
  title?: string;
  /** Attached on read from the project's engines map; never written. Absent = Claude. */
  engine?: string;
  /** Read only while migrating old favorite snapshots. Never written by new clients. */
  customTitle?: string;
}

/**
 * What can be done to the favorites, one change at a time — the same rule on the server
 * (which edits the file) and in every window (which shows it at once and sends it). Nobody
 * saves a whole list: a copy read earlier would undo what was changed since.
 */
export type PinnedChange =
  | { readonly type: 'star'; readonly sessionId: string; readonly cwd: string; readonly title?: string }
  | { readonly type: 'unstar'; readonly sessionId: string }
  | { readonly type: 'reorder'; readonly sessionIds: ReadonlyArray<string> };

export function isPinnedChange(value: unknown): value is PinnedChange {
  const c = value as { type?: unknown; sessionId?: unknown; cwd?: unknown; sessionIds?: unknown } | null | undefined;
  switch (c?.type) {
    case 'star': return typeof c.sessionId === 'string' && !!c.sessionId && typeof c.cwd === 'string' && !!c.cwd;
    case 'unstar': return typeof c.sessionId === 'string' && !!c.sessionId;
    case 'reorder': return Array.isArray(c.sessionIds) && c.sessionIds.every((id) => typeof id === 'string');
    default: return false;
  }
}

/** The favorites after one change. Same array when it changes nothing. */
export function withPinnedChange(list: ReadonlyArray<PinnedSession>, change: PinnedChange): ReadonlyArray<PinnedSession> {
  switch (change.type) {
    case 'star': return list.some((s) => s.sessionId === change.sessionId) ? list
      : [...list, { sessionId: change.sessionId, cwd: change.cwd, ...(change.title ? { title: change.title } : {}) }];
    case 'unstar': return list.some((s) => s.sessionId === change.sessionId) ? list.filter((s) => s.sessionId !== change.sessionId) : list;
    case 'reorder': return inOrder(list, (s) => s.sessionId, change.sessionIds);
  }
}
