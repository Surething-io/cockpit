/**
 * Addresses of the /ws/global-state feed. useWebSocket shares ONE socket per URL
 * string, so every subscriber on a page must use the same string or the page opens
 * a second socket — and the server builds and pushes a second snapshot on every
 * state.json change.
 *
 * The desktop takes the default (top 20, plus running/unread). The mobile list (/m)
 * wants everything retained (the server keeps at most 100), and the title bridge on
 * that page follows it, so the page stays on one socket and titles of rows 21–100
 * update live too. The desktop workspace asks for the same full list while the
 * session column shows a cross-project scope — one socket in the workspace
 * window, relayed to the project iframes (feature-workspace globalSessionsRelay.ts).
 */
export const GLOBAL_STATE_FEED_URL = '/ws/global-state';
export const MOBILE_GLOBAL_STATE_FEED_URL = '/ws/global-state?limit=100';

/** The feed URL for the current page. Client-only (reads window.location); /m never
 *  changes route client-side — MobileApp only pushes same-URL history entries. */
export function globalStateFeedUrlForPage(): string {
  if (typeof window === 'undefined') return GLOBAL_STATE_FEED_URL;
  const path = window.location.pathname;
  return path === '/m' || path.startsWith('/m/') ? MOBILE_GLOBAL_STATE_FEED_URL : GLOBAL_STATE_FEED_URL;
}
