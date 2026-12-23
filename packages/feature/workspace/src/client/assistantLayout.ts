/** Where the assistant bubble and its popup go. Pure: AssistantDock measures and draws. */

export interface Size { width: number; height: number }
/** Distance of the bubble from the window's right and bottom edges, so it keeps its corner when the window resizes. */
export interface BubblePlace { right: number; bottom: number }

export const BUBBLE = 44;
export const DEFAULT_PLACE: BubblePlace = { right: 20, bottom: 96 };
const GAP = 10;
const MARGIN = 8;
const PANEL: Size = { width: 420, height: 640 };
/** Enlarged: wide enough for tables and code, and as tall as the window lets it. */
const LARGE_WIDTH = 860;
/** Enlarging must give at least this much more area to be worth a button. */
const WORTH_IT = 1.3;
/** Below this a popup above or below the bubble is too short to chat in; beside it is better. */
const MIN_HEIGHT = 480;

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

/** Keep the whole bubble on screen. */
export function clampPlace(place: BubblePlace, view: Size): BubblePlace {
  return {
    right: clamp(place.right, MARGIN, view.width - BUBBLE - MARGIN),
    bottom: clamp(place.bottom, MARGIN, view.height - BUBBLE - MARGIN),
  };
}

/** The stored place, or the default when there is none or it is not one. */
export function parsePlace(raw: string | null): BubblePlace {
  try {
    const p = JSON.parse(raw ?? '') as Partial<BubblePlace> | null;
    if (Number.isFinite(p?.right) && Number.isFinite(p?.bottom)) return { right: p!.right!, bottom: p!.bottom! };
  } catch { /* absent or not ours */ }
  return DEFAULT_PLACE;
}

interface Box { left: number; top: number; width: number; height: number }

/** The popup's box: above or below the bubble, whichever has more room; beside it when neither has enough. */
export function panelBox(place: BubblePlace, view: Size): Box {
  const bubble = { left: view.width - place.right - BUBBLE, top: view.height - place.bottom - BUBBLE };
  const width = Math.min(PANEL.width, view.width - 2 * MARGIN);
  const above = bubble.top - GAP - MARGIN;
  const below = view.height - (bubble.top + BUBBLE) - GAP - MARGIN;
  const room = Math.max(above, below);
  const beside = Math.max(bubble.left, view.width - bubble.left - BUBBLE) - GAP - MARGIN;
  if (room < MIN_HEIGHT && beside >= width) {
    const height = Math.min(PANEL.height, view.height - 2 * MARGIN);
    const onLeft = bubble.left >= view.width - bubble.left - BUBBLE;
    return {
      left: onLeft ? bubble.left - GAP - width : bubble.left + BUBBLE + GAP,
      top: clamp(bubble.top + BUBBLE - height, MARGIN, view.height - height - MARGIN),
      width, height,
    };
  }
  const height = Math.min(PANEL.height, room);
  return {
    left: clamp(bubble.left + BUBBLE - width, MARGIN, view.width - width - MARGIN),
    top: above >= below ? bubble.top - GAP - height : bubble.top + BUBBLE + GAP,
    width, height,
  };
}

/**
 * The enlarged popup, still beside, above or below the bubble — whichever gives the most
 * room. Null when the window is too small for it to be any real gain over `panelBox`.
 */
export function largePanelBox(place: BubblePlace, view: Size): Box | null {
  const normal = panelBox(place, view);
  const bubble = { left: view.width - place.right - BUBBLE, top: view.height - place.bottom - BUBBLE };
  const above = bubble.top - GAP - MARGIN;
  const below = place.bottom - GAP - MARGIN;
  const onLeft = bubble.left >= place.right;
  const besideWidth = Math.min(LARGE_WIDTH, (onLeft ? bubble.left : place.right) - GAP - MARGIN);
  const beside: Box = {
    left: onLeft ? bubble.left - GAP - besideWidth : bubble.left + BUBBLE + GAP,
    top: MARGIN, width: besideWidth, height: view.height - 2 * MARGIN,
  };
  const width = Math.min(LARGE_WIDTH, view.width - 2 * MARGIN);
  const stacked: Box = {
    left: clamp(bubble.left + BUBBLE - width, MARGIN, view.width - width - MARGIN),
    top: above >= below ? MARGIN : bubble.top + BUBBLE + GAP,
    width, height: Math.max(above, below),
  };
  const area = (box: Box) => box.width * box.height;
  const best = [beside, stacked]
    .filter((box) => box.width >= normal.width && box.height >= normal.height)
    .sort((a, b) => area(b) - area(a))[0];
  return best && area(best) >= WORTH_IT * area(normal) ? best : null;
}

/** `14:35` today, with the date before that. 24-hour, like the message times in the chat. */
export function replyTime(at: number, now: Date, locale: string): string {
  const date = new Date(at);
  const today = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(locale, {
    ...(today ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}
