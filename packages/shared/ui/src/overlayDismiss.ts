'use client';

/**
 * How a full-screen overlay is dismissed on a phone, besides its ✕ / Esc:
 *
 * - useEdgeSwipeBack — a drag from its left edge slides it off (touch only).
 * - useHistoryBackClose — the system Back (Android back gesture / button,
 *   browser Back) closes it instead of leaving the page underneath.
 * - useOverlayDismiss — both, for overlays shared with the desktop: history
 *   only on a compact (phone) layout, where nothing else answers Back.
 *
 * Both close through the overlay's own onClose, so a dismissal is exactly a ✕.
 */

import { createElement, useEffect, useRef, type RefObject } from 'react';
import { useLayoutMode } from './layoutMode';

/** A drag must start this close to the overlay's left edge: elsewhere a sideways
 *  drag belongs to the content (a diff scrolls horizontally). */
const EDGE_PX = 40;
/** Finger travel that settles which way a drag goes. */
const SLOP_PX = 8;
export type SwipeEdge = 'left' | 'right';

/** The edge of `rect` a touch at `x` begins on, if any. */
export function swipeEdgeAt(x: number, rect: { left: number; right: number }): SwipeEdge | null {
  if (x - rect.left <= EDGE_PX) return 'left';
  return rect.right - x <= EDGE_PX ? 'right' : null;
}

/** Whose drag it is once it has moved by (dx, dy) from `edge`: a sideways one inward dismisses. */
export function edgeDragOwner(edge: SwipeEdge, dx: number, dy: number): 'overlay' | 'content' | null {
  if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return null;
  return Math.abs(dx) > Math.abs(dy) && (edge === 'left') === (dx > 0) ? 'overlay' : 'content';
}

export interface EdgeDrag {
  readonly edge: SwipeEdge;
  /** Travel of the finger since it landed. */
  readonly dx: number;
  /** Feed every touchmove. Null until it is clear whose drag it is. */
  move(e: TouchEvent): 'overlay' | 'content' | null;
  /** Whether a touchend / touchcancel lifted this finger. */
  endedBy(e: TouchEvent): boolean;
}

/**
 * Follow the finger that just landed, if it did so on an edge. Others already on the glass do not
 * matter while they rest: a thumb holding the phone, or one whose touchend the browser never got
 * (some Android shells drop it, and it then counts as down for good). Once one moves it is a pinch.
 */
export function beginEdgeDrag(e: TouchEvent, rect: { left: number; right: number }): EdgeDrag | null {
  if (e.changedTouches.length !== 1) return null;
  const { identifier, clientX, clientY } = e.changedTouches[0];
  const edge = swipeEdgeAt(clientX, rect);
  if (!edge) return null;
  const others = Array.from(e.touches).filter((touch) => touch.identifier !== identifier);
  let owner: 'overlay' | 'content' | null = null;
  let dx = 0;
  return {
    edge,
    get dx() { return dx; },
    move(event) {
      const touches = Array.from(event.touches);
      const finger = touches.find((touch) => touch.identifier === identifier);
      const pinching = touches.some((now) => {
        if (now.identifier === identifier) return false;
        const was = others.find((other) => other.identifier === now.identifier);
        // One that was not there before is a finger whose touchdown the browser never got.
        return !was || Math.hypot(now.clientX - was.clientX, now.clientY - was.clientY) > SLOP_PX;
      });
      if (!finger || pinching) return (owner = 'content');
      dx = finger.clientX - clientX;
      return (owner ??= edgeDragOwner(edge, dx, finger.clientY - clientY));
    },
    endedBy: (event) => !Array.from(event.touches).some((touch) => touch.identifier === identifier),
  };
}

/** Release past this share of the width, or faster than FLICK, closes. */
const COMMIT_FRACTION = 0.3;
const FLICK_PX_PER_MS = 0.5;
const SLIDE = 'transform 200ms ease-out';

/**
 * Phone back gesture for a full-screen overlay: a drag that starts at its left
 * edge moves the overlay with the finger, and a release far or fast enough
 * slides it off and calls `onBack` — exactly what tapping its ✕ does. Anything
 * shorter springs back.
 *
 * Native listeners (touchmove is non-passive so a horizontal drag can stop the
 * page from scrolling or the browser from swiping too). The overlay's own
 * transform is written directly, never through React state, so the drag does
 * not re-render its (heavy) diff content on every frame.
 *
 * Touches inside the overlay are kept from bubbling further: on /m the overlay
 * sits inside the page track, whose own swipe would otherwise slide the whole
 * chat back to the list underneath it.
 *
 * `edges: 'both'` also takes a leftward drag from the right edge: for content that never
 * scrolls sideways itself.
 */
export function useEdgeSwipeBack(ref: RefObject<HTMLElement | null>, onBack: () => void, edges: 'left' | 'both' = 'left'): void {
  const onBackRef = useRef(onBack);
  useEffect(() => { onBackRef.current = onBack; });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let drag: EdgeDrag | null = null;
    /** The overlay is following the finger. */
    let sliding = false;
    let startT = 0;
    let dx = 0;

    const springBack = () => {
      if (sliding) {
        el.style.transition = SLIDE;
        el.style.transform = 'translateX(0)';
      }
      sliding = false;
      drag = null;
    };
    const onStart = (e: TouchEvent) => {
      e.stopPropagation();
      // Another finger ends a drag under way, or the overlay would stay where it was dragged to.
      springBack();
      const next = beginEdgeDrag(e, el.getBoundingClientRect());
      if (!next || (next.edge === 'right' && edges === 'left')) return;
      drag = next;
      startT = e.timeStamp;
      dx = 0;
    };
    const onMove = (e: TouchEvent) => {
      e.stopPropagation();
      if (!drag) return;
      const owner = drag.move(e);
      if (owner === 'content') springBack();
      if (owner !== 'overlay') return;
      if (!sliding) el.style.transition = 'none';
      sliding = true;
      e.preventDefault();
      dx = drag.edge === 'left' ? Math.max(0, drag.dx) : Math.min(0, drag.dx);
      el.style.transform = `translateX(${dx}px)`;
    };
    const onEnd = (e: TouchEvent) => {
      e.stopPropagation();
      if (!drag?.endedBy(e)) return;
      const { edge } = drag;
      const width = el.getBoundingClientRect().width;
      const speed = Math.abs(dx) / Math.max(1, e.timeStamp - startT);
      if (!sliding || (Math.abs(dx) <= width * COMMIT_FRACTION && speed <= FLICK_PX_PER_MS)) return springBack();
      drag = null;
      sliding = false;
      el.style.transition = SLIDE;
      el.style.transform = `translateX(${edge === 'left' ? width : -width}px)`;
      // Close once it is off screen; the overlay unmounts with its transform.
      window.setTimeout(() => onBackRef.current(), 200);
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [ref, edges]);
}

/**
 * Lets the edge swipe start over a framed page: an iframe keeps every touch on it, so the
 * overlay never sees the drag. Covers only a sliver of the left edge, on touch screens; the
 * rest of the page keeps its own taps and its scrolling in both directions. Render it after
 * the iframe, in the same positioned box.
 */
export function FrameEdgeSwipeStrip() {
  return createElement('div', {
    'aria-hidden': true,
    'data-edge-swipe': '',
    className: 'absolute inset-y-0 left-0 z-10 hidden w-5 touch-none [@media(pointer:coarse)]:block',
  });
}

/** History-state key of an overlay's entry (see useHistoryBackClose). */
export const OVERLAY_KEY = 'cockpitOverlay';

/** Whether the current history entry belongs to an open overlay. */
export function overlayEntryOnTop(): boolean {
  return Boolean((window.history.state as Record<string, unknown> | null)?.[OVERLAY_KEY]);
}

/** Overlays opened while a closed one's entry is being popped; null when no pop is under way. */
let waitingForPop: Set<() => void> | null = null;

type NavigationApi = {
  readonly currentEntry: { readonly key: string } | null;
  traverseTo(key: string): { readonly committed: Promise<unknown>; readonly finished: Promise<unknown> };
};
const navigationApi = () => (window as { navigation?: NavigationApi }).navigation;

const POP_TIMEOUT_MS = 500;

/**
 * Pop our own entry, back to the one it was put on (`below`). A page framed in the overlay adds
 * an entry per navigation, and `history.back()` would only undo the last of those; it is the
 * fallback for browsers without the Navigation API. Either only starts the traversal: popstate
 * says when it is done.
 *
 * It may never say so: the entry below can have been dropped from a full history, and a `back()`
 * spent inside a frame is not reported here. Overlays wait for this pop, so it always ends.
 */
function popOwnEntry(below: string | undefined): void {
  const waiting = new Set<() => void>();
  waitingForPop = waiting;
  const end = () => {
    window.clearTimeout(timer);
    window.removeEventListener('popstate', end);
    if (waitingForPop === waiting) waitingForPop = null;
    waiting.forEach((run) => run());
    waiting.clear();
  };
  const timer = window.setTimeout(end, POP_TIMEOUT_MS);
  window.addEventListener('popstate', end);
  const navigation = below ? navigationApi() : undefined;
  if (!navigation) {
    window.history.back();
    return;
  }
  const { committed, finished } = navigation.traverseTo(below!);
  committed.catch(end);
  finished.catch(() => {});
}

/**
 * Let the system Back (Android back gesture / button, browser Back) close a
 * full-screen overlay — the same as tapping its ✕ — instead of leaving the
 * page underneath while the overlay stays open.
 *
 * While mounted (and `enabled`) the overlay owns one history entry on top. It
 * copies the entry below's state, so /m's MobileApp popstate handler still reads
 * "chat page" from it and does nothing. Back pops the entry → `onClose`. Closing
 * any other way (✕, edge swipe) pops the entry ourselves on unmount, so the
 * history does not collect dead overlay entries.
 *
 * Whoever rewrites the entry below while an overlay is open (MobileApp switching
 * the chat from inside a sheet) must not replaceState the overlay's entry away —
 * see overlayEntryOnTop and MobileApp's writeChatEntry.
 *
 * The pop on unmount is deferred one task and cancelled by a remount: React
 * StrictMode mounts effects twice, and a `history.back()` racing the second
 * `pushState` would drop the entry it just pushed.
 *
 * For the same reason an overlay opened while that pop is under way takes its
 * entry only once the pop is done; otherwise the pop would remove the new entry
 * and close the new overlay.
 *
 * `guarded`: `onClose` may refuse, now or after asking. The spent entry is replaced before it
 * is called, so Back can never reach the page below while the overlay is up; the unmount
 * pops the replacement like any other.
 */
export function useHistoryBackClose(onClose: () => void, enabled = true, guarded = false): void {
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  const tokenRef = useRef('');
  const pendingPopRef = useRef(0);
  const belowRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    if (!tokenRef.current) tokenRef.current = Math.random().toString(36).slice(2);
    const token = tokenRef.current;
    const ours = () => (window.history.state as Record<string, unknown> | null)?.[OVERLAY_KEY] === token;

    if (pendingPopRef.current) {
      // StrictMode remount: our entry is still on top, keep it.
      window.clearTimeout(pendingPopRef.current);
      pendingPopRef.current = 0;
    }
    const onPop = () => {
      if (ours()) return;
      if (guarded) pushEntry();
      onCloseRef.current();
    };
    const pushEntry = () => {
      if (!ours()) {
        belowRef.current = navigationApi()?.currentEntry?.key;
        const below = (window.history.state as Record<string, unknown> | null) ?? {};
        window.history.pushState({ ...below, [OVERLAY_KEY]: token }, '');
      }
    };
    const takeEntry = () => {
      pushEntry();
      window.addEventListener('popstate', onPop);
    };
    const waiting = waitingForPop;
    if (waiting) waiting.add(takeEntry); else takeEntry();
    return () => {
      waiting?.delete(takeEntry);
      window.removeEventListener('popstate', onPop);
      pendingPopRef.current = window.setTimeout(() => {
        pendingPopRef.current = 0;
        if (ours()) popOwnEntry(belowRef.current);
      }, 0);
    };
  }, [enabled, guarded]);
}

/**
 * Edge swipe + (on a compact layout) system Back, both = the overlay's ✕.
 * `ref` is the overlay's outermost full-screen element (the scrim).
 */
export function useOverlayDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void, edges: 'left' | 'both' = 'left'): void {
  useEdgeSwipeBack(ref, onClose, edges);
  useHistoryBackClose(onClose, useLayoutMode() === 'compact');
}
