'use client';

import { memo, useEffect, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ASSISTANT_BUBBLE, AssistantBubbleMark } from '../AssistantBubbleMark';
import type { AssistantStatus } from '../../shared/assistant';
import { type BubbleAnchor, PHONE_BUBBLE, PHONE_BUBBLE_EDGE, PHONE_BUBBLE_MARGIN, bubbleTop, clamp } from './bubblePlace';

const PLACE_KEY = 'cockpit-assistant-bubble-phone';
/** A press that moves less than this is a tap. */
const DRAG_THRESHOLD = 5;
const RAIL = ':scope > [data-jump-rail], :scope > * > [data-jump-rail]';

/** Distance from the lower edge, so it keeps to the composer when the keyboard opens. Shared by both pages. */
let wantedBottom: number | null = null;
/** Both pages have a bubble and stay mounted: each settles anew when either was moved. */
const settlers = new Set<() => void>();
function readBottom(): number {
  if (wantedBottom === null) {
    try { wantedBottom = Number(localStorage.getItem(PLACE_KEY)) || PHONE_BUBBLE_MARGIN; } catch { wantedBottom = PHONE_BUBBLE_MARGIN; }
  }
  return wantedBottom;
}

/**
 * The assistant's bubble on the phone (PDR-0007). Render it straight into the positioned box of the
 * messages or the list. It follows the finger anywhere in that box and, let go, settles in the blank
 * strip at the right, at that height and beside the jump buttons, so at rest it covers no reply.
 */
export const AssistantBubble = memo(function AssistantBubble({ state, hidden, onOpen }: {
  state: AssistantStatus | null;
  /** The open popup draws it in the same place, above its scrim. */
  hidden?: boolean;
  onOpen: (from: BubbleAnchor) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  /** Null until measured: the server cannot know the height. */
  const [top, setTop] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const press = useRef<{ x: number; y: number; left: number; top: number; to: { left: number; top: number } | null } | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    const bubble = ref.current!;
    const area = bubble.parentElement!;
    const settle = () => {
      const rail = area.querySelector(RAIL)?.getBoundingClientRect();
      const box = area.getBoundingClientRect();
      // Not laid out yet: the observer calls again once it is.
      if (box.height) setTop(bubbleTop(readBottom(), box.height, rail ? { top: rail.top - box.top, bottom: rail.bottom - box.top } : null));
    };
    settlers.add(settle);
    const resized = new ResizeObserver(settle);
    // The transcript arrives after the bubble, and its jump buttons after that.
    const changed = new MutationObserver(() => watch());
    const watch = () => {
      changed.disconnect();
      resized.disconnect();
      changed.observe(area, { childList: true });
      for (const child of area.children) if (child !== bubble) changed.observe(child, { childList: true });
      resized.observe(area);
      const rail = area.querySelector(RAIL);
      if (rail) resized.observe(rail);
    };
    watch();
    // A drag that starts on the bubble is the bubble's: kept from the page swipe (MobileApp), which
    // listens natively further up.
    const keep = (e: TouchEvent) => e.stopPropagation();
    const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
    for (const type of touches) bubble.addEventListener(type, keep, { passive: true });
    return () => {
      settlers.delete(settle);
      changed.disconnect();
      resized.disconnect();
      for (const type of touches) bubble.removeEventListener(type, keep);
    };
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    suppressClick.current = false;
    press.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.offsetLeft, top: e.currentTarget.offsetTop, to: null };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p) return;
    const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
    if (!p.to && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    const area = e.currentTarget.parentElement!;
    p.to = {
      left: clamp(p.left + dx, PHONE_BUBBLE_EDGE, area.clientWidth - PHONE_BUBBLE - PHONE_BUBBLE_EDGE),
      top: clamp(p.top + dy, PHONE_BUBBLE_MARGIN, area.clientHeight - PHONE_BUBBLE - PHONE_BUBBLE_MARGIN),
    };
    setDrag(p.to);
  };
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const to = press.current?.to;
    press.current = null;
    if (!to) return;
    suppressClick.current = true;
    wantedBottom = e.currentTarget.parentElement!.clientHeight - PHONE_BUBBLE - to.top;
    try { localStorage.setItem(PLACE_KEY, String(Math.round(wantedBottom))); } catch { /* private mode: this page only */ }
    for (const settle of settlers) settle();
    setDrag(null);
  };
  // The system took the finger (its own back gesture): as if it had not been dragged.
  const onPointerCancel = () => { press.current = null; setDrag(null); };

  return (
    <button
      ref={ref}
      type="button"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={(e) => {
        // The click a drag ends with is not one.
        if (suppressClick.current) { suppressClick.current = false; return; }
        const page = e.currentTarget.closest('[data-mobile-app]')!.getBoundingClientRect().bottom;
        onOpen({
          bottom: page - e.currentTarget.getBoundingClientRect().bottom,
          below: page - e.currentTarget.parentElement!.getBoundingClientRect().bottom,
        });
      }}
      aria-label={[t('assistant.title'), state && t(`assistant.${state}`)].filter(Boolean).join(' · ')}
      aria-haspopup="dialog"
      style={{ width: PHONE_BUBBLE, height: PHONE_BUBBLE, top: drag?.top ?? top ?? 0, left: drag?.left ?? `calc(100% - ${PHONE_BUBBLE + PHONE_BUBBLE_EDGE}px)` }}
      // The press area is taller than the circle, not wider: beside it is text to tap and select.
      className={`${ASSISTANT_BUBBLE} absolute z-20 before:absolute before:-inset-y-2 before:inset-x-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${drag ? 'scale-125' : 'transition-transform duration-200'} ${hidden || top === null ? 'invisible' : ''}`}
    >
      <AssistantBubbleMark small state={state} />
    </button>
  );
});
