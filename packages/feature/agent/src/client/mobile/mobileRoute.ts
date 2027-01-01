import { OVERLAY_KEY } from '@cockpit/shared-ui';

/**
 * The /m deep link for one session — the route's own contract: page.tsx reads
 * `cwd` + `sessionId` and MobileApp opens that chat directly (it honours the
 * pair only together). Session rows are real links to it, so a tap that lands
 * before hydration still opens the session.
 */
export function mobileSessionPath(cwd: string, sessionId: string): string {
  return `/m?${new URLSearchParams({ cwd, sessionId }).toString()}`;
}

/** History-state key of the entry pushed when a chat opens, so popstate (system Back/Forward) can tell it from the list's. */
export const CHAT_MARKER = 'cockpitMobileChat';

export function isChatEntry(state: unknown): boolean {
  return Boolean((state as Record<string, unknown> | null)?.[CHAT_MARKER]);
}

/**
 * State of the chat entry seeded above `current` when /m opens straight into a session.
 *
 * It carries over what Next keeps in the entry. Next adds that itself to entries pushed once
 * its router has mounted, but the seed is written before then, and going back to an entry
 * without it makes Next reload the page: closing any menu or sheet did, and dropped the new
 * chat just picked. A leftover overlay mark (a reload under an open sheet) is not carried.
 */
export function seededChatState(current: unknown, chat: object): Record<string, unknown> {
  const state: Record<string, unknown> = { ...(current as object | null), [CHAT_MARKER]: chat };
  delete state[OVERLAY_KEY];
  return state;
}
