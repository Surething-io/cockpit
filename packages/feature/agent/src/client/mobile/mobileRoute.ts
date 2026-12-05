/**
 * The /m deep link for one session — the route's own contract: page.tsx reads
 * `cwd` + `sessionId` and MobileApp opens that chat directly (it honours the
 * pair only together). Session rows are real links to it, so a tap that lands
 * before hydration still opens the session.
 */
export function mobileSessionPath(cwd: string, sessionId: string): string {
  return `/m?${new URLSearchParams({ cwd, sessionId }).toString()}`;
}
