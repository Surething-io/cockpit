import type { ToolCallInfo } from '@cockpit/feature-agent';

/** What the Explorer-panel file-changes overlay is currently showing. */
export interface FileDiffRequest {
  /** Identity of the source message — stable while it keeps streaming. */
  messageId: string;
  toolCalls: ToolCallInfo[];
  cwd?: string;
  sessionId?: string;
}

/**
 * Reducer for that overlay.
 *
 * A `live` push comes from a still-streaming message that just appended a tool
 * call. It may only refresh an overlay ALREADY showing that message — never
 * (re)open one the user closed or swapped away from. A user click (live=false)
 * always wins and replaces whatever is there.
 */
export function nextFileDiffRequest(
  prev: FileDiffRequest | null,
  next: FileDiffRequest,
  live: boolean,
): FileDiffRequest | null {
  if (!live) return next;
  if (prev?.messageId !== next.messageId) return prev;
  return { ...prev, toolCalls: next.toolCalls };
}

/**
 * Whether the overlay covers the whole pane row.
 *
 * Derived in render, never held as state that an effect syncs to the open
 * edge: the overlay's FIRST commit must already have its final geometry. An
 * earlier version opened as a half-width column and flipped to full width in a
 * layout effect. Nothing painted in between, but any layout read in that first
 * commit laid the chat out at half width, and the browser's scroll anchoring
 * shifted the chat's scrollTop on the way there and back without the two
 * moves cancelling — the reader returned from the diff to a different turn.
 *
 * `override` is this one viewing's expand/collapse press (null = none yet), so
 * every open starts from the remembered default.
 */
export function diffFullscreenFor(open: boolean, override: boolean | null, byDefault: boolean): boolean {
  return open && (override ?? byDefault);
}
