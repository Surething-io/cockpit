/**
 * "This shared list changed on the server" — one global-state message for the lists every
 * window keeps a copy of (Bots, skills, HTML apps, code comments).
 *
 * A window that changes one tells the other frames itself, over a BroadcastChannel; a
 * change made by a `cockpit` command, or in another browser, reaches them only through
 * the server. Browser-safe: no node imports.
 */
export const RESOURCE_CHANGED = 'resource-changed';

export type SharedResource = 'bots' | 'skills' | 'html-apps' | 'comments';

/** The resource a global-state message says changed, or null for any other message. */
export function changedResource(message: unknown): SharedResource | null {
  const m = message as { type?: unknown; resource?: SharedResource } | null;
  return m?.type === RESOURCE_CHANGED && typeof m.resource === 'string' ? m.resource : null;
}
