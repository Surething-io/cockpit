/** Where the phone's assistant bubble rests (PDR-0007). Pure: AssistantBubble measures and draws. */

/** Right of a reply 40px are blank (MessageList's `px-8` and the reply's `pr-2`, at /m's 16px root): the bubble and a gap to the edge. */
export const PHONE_BUBBLE = 36;
export const PHONE_BUBBLE_EDGE = 3;
export const PHONE_BUBBLE_MARGIN = 8;

/** Where the bubble was tapped, as distances that hold when the keyboard shortens the page. */
export interface BubbleAnchor {
  /** From the page's lower edge to the bubble's. */
  bottom: number;
  /** From the page's lower edge to the box it floats in: the composer's height, or none on the list. */
  below: number;
}

export const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

/**
 * The bubble's top in an area `height` tall: as near as possible to `bottom` from its lower edge,
 * inside it, and clear of the jump buttons (`rail`) where there is room above or below them.
 */
export function bubbleTop(bottom: number, height: number, rail: { top: number; bottom: number } | null): number {
  const max = Math.max(PHONE_BUBBLE_MARGIN, height - PHONE_BUBBLE - PHONE_BUBBLE_MARGIN);
  const at = clamp(height - PHONE_BUBBLE - bottom, PHONE_BUBBLE_MARGIN, max);
  if (!rail) return at;
  const above = rail.top - PHONE_BUBBLE - PHONE_BUBBLE_MARGIN;
  const below = rail.bottom + PHONE_BUBBLE_MARGIN;
  if (at <= above || at >= below) return at;
  const free = [above, below].filter((top) => top >= PHONE_BUBBLE_MARGIN && top <= max);
  return free.sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0] ?? at;
}
