/**
 * Keeps the phone UI scrolling when the browser's own vertical scrolling has stopped working.
 *
 * Seen in Native Alpha (an Android WebView shell): its touch listener swallows a second finger's
 * touchdown, after which taps and touch events still arrive but no list scrolls until a reload.
 * A finger that clearly drags up or down over a list with room to move, while the list stays put,
 * means that state: from then on the list follows the finger from here. The browser scrolling
 * anything by itself ends it. `onFreeze` gets the touches that led up to it, without any content.
 */

const SLOP_PX = 8;
/** What it takes to call scrolling frozen; once it is, the next drags only need the second set. */
const FIRST = { px: 48, ms: 120, frames: 4 };
const AGAIN = { px: SLOP_PX, ms: 30, frames: 2 };
/** A finger that rests this long first is selecting text, not scrolling. */
const LONG_PRESS_MS = 400;
const TRAIL_LENGTH = 80;
const GLIDE_DECAY_PER_MS = 0.997;
const GLIDE_MIN_PX_PER_MS = 0.03;

export interface FreezeReport {
  userAgent: string;
  view: { width: number; height: number; scale: number };
  list: { tag: string; top: number; max: number };
  /** `[ms before the freeze, what happened]`, oldest first. */
  trail: Array<[number, string]>;
}

interface Point { x: number; y: number }
interface Drag {
  id: number;
  target: Element;
  start: Point;
  at: Point;
  startedAt: number;
  others: Map<number, Point>;
  event: TouchEvent;
  list: HTMLElement | null;
  /** Direction `scrollTop` should take: 1 when the finger moves up. */
  direction: 1 | -1;
  listTop: number;
  decidedAt: number;
  frames: number;
  driving: boolean;
  drivenY: number;
  samples: Array<{ y: number; t: number }>;
}

const pointOf = (touch: Touch): Point => ({ x: touch.clientX, y: touch.clientY });
const maxTop = (el: HTMLElement) => el.scrollHeight - el.clientHeight;

/** The nearest list that can still move that way; null when scrolling here is switched off on purpose. */
function listFor(target: Element, direction: 1 | -1): HTMLElement | null {
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    const style = getComputedStyle(el);
    if (style.touchAction === 'none') return null;
    if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue;
    const max = maxTop(el);
    if (max <= 1) continue;
    if (direction === 1 ? el.scrollTop < max - 1 : el.scrollTop > 1) return el;
    if (style.overscrollBehaviorY !== 'auto') return null;
  }
  return null;
}

export function attachScrollRescue(onFreeze: (report: FreezeReport) => void): () => void {
  let drag: Drag | null = null;
  let frozen = false;
  let frame = 0;
  let glide = 0;
  let trail: Array<{ t: number; what: string }> = [];

  const note = (what: string) => {
    trail.push({ t: performance.now(), what });
    if (trail.length > TRAIL_LENGTH) trail = trail.slice(-TRAIL_LENGTH);
  };
  const noteTouch = (e: TouchEvent) => {
    const points = Array.from(e.touches, (t) => `${t.identifier}:${Math.round(t.clientX)},${Math.round(t.clientY)}`).join(' ');
    if (e.type === 'touchmove' && trail.at(-1)?.what.startsWith('touchmove')) trail.pop();
    const target = e.target instanceof Element ? e.target : null;
    const place = target?.closest('[data-image-overlay]') ? ' image' : target?.closest('[data-edge-swipe]') ? ' edge-strip' : '';
    note(`${e.type} [${points}] ${target?.tagName ?? '?'}${place}`);
  };
  const report = (list: HTMLElement): FreezeReport => {
    const now = performance.now();
    return {
      userAgent: navigator.userAgent,
      view: { width: window.innerWidth, height: window.innerHeight, scale: window.visualViewport?.scale ?? 1 },
      list: { tag: list.tagName, top: Math.round(list.scrollTop), max: maxTop(list) },
      trail: trail.map(({ t, what }) => [Math.round(now - t), what]),
    };
  };
  const scrollTo = (list: HTMLElement, top: number) => list.scrollTo({ top, behavior: 'instant' });
  /** The browser scrolled by itself, or something else owns this drag. */
  const leave = (alive: boolean) => {
    if (alive) frozen = false;
    drag = null;
  };

  const step = () => {
    frame = 0;
    const d = drag;
    if (!d) return;
    // A script handles this drag itself (page swipe, terminal, image).
    if (d.event.defaultPrevented) return leave(false);
    for (const touch of Array.from(d.event.touches)) {
      const landed = d.others.get(touch.identifier);
      if (landed && Math.hypot(touch.clientX - landed.x, touch.clientY - landed.y) > SLOP_PX) return leave(false);
    }
    const now = performance.now();
    if (!d.list) {
      const dx = d.at.x - d.start.x;
      const dy = d.at.y - d.start.y;
      if (Math.abs(dx) < SLOP_PX && Math.abs(dy) < SLOP_PX) return;
      if (Math.abs(dx) >= Math.abs(dy) || now - d.startedAt > LONG_PRESS_MS) return leave(false);
      d.direction = dy < 0 ? 1 : -1;
      d.list = listFor(d.target, d.direction);
      if (!d.list) return leave(false);
      d.listTop = d.list.scrollTop;
      d.decidedAt = now;
      return;
    }
    const top = d.list.scrollTop;
    if (d.driving) {
      if (Math.abs(top - d.listTop) > 2) return leave(true);
      scrollTo(d.list, top - (d.at.y - d.drivenY));
      d.drivenY = d.at.y;
      d.listTop = d.list.scrollTop;
      return;
    }
    if ((top - d.listTop) * d.direction > 1) return leave(true);
    // Moved the other way: that was a script, such as a reply being followed.
    d.listTop = top;
    d.frames++;
    const need = frozen ? AGAIN : FIRST;
    if ((d.start.y - d.at.y) * d.direction < need.px || now - d.decidedAt < need.ms || d.frames < need.frames) return;
    if (!frozen) {
      frozen = true;
      onFreeze(report(d.list));
    }
    d.driving = true;
    d.drivenY = d.at.y;
  };

  const startGlide = (list: HTMLElement, velocity: number) => {
    let v = velocity;
    let last = performance.now();
    let top = list.scrollTop;
    const tick = (now: number) => {
      const dt = Math.max(0, now - last);
      last = now;
      top += v * dt;
      v *= GLIDE_DECAY_PER_MS ** dt;
      const before = list.scrollTop;
      scrollTo(list, top);
      const stuck = dt > 0 && list.scrollTop === before && Math.abs(top - before) > 1;
      glide = stuck || Math.abs(v) < GLIDE_MIN_PX_PER_MS ? 0 : requestAnimationFrame(tick);
    };
    glide = requestAnimationFrame(tick);
  };

  const onStart = (e: TouchEvent) => {
    noteTouch(e);
    cancelAnimationFrame(glide);
    glide = 0;
    drag = null;
    const target = e.target instanceof Element ? e.target : null;
    if (e.changedTouches.length !== 1 || !target || target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const finger = e.changedTouches[0];
    const at = pointOf(finger);
    const now = performance.now();
    drag = {
      id: finger.identifier, target, start: at, at, startedAt: now, event: e,
      // Fingers already down, including ones the browser never saw lift, matter only if they move.
      others: new Map(Array.from(e.touches).filter((t) => t.identifier !== finger.identifier).map((t) => [t.identifier, pointOf(t)])),
      list: null, direction: 1, listTop: 0, decidedAt: 0, frames: 0, driving: false, drivenY: 0, samples: [{ y: at.y, t: now }],
    };
  };
  const onMove = (e: TouchEvent) => {
    noteTouch(e);
    if (!drag) return;
    drag.event = e;
    const finger = Array.from(e.touches).find((t) => t.identifier === drag!.id);
    if (!finger) return leave(false);
    drag.at = pointOf(finger);
    const now = performance.now();
    drag.samples = [...drag.samples.filter((s) => now - s.t < 100), { y: drag.at.y, t: now }];
    // After this event's other listeners, and after the frame's own scrolling.
    if (!frame) frame = requestAnimationFrame(step);
  };
  const onEnd = (e: TouchEvent) => {
    noteTouch(e);
    const d = drag;
    if (!d || Array.from(e.touches).some((t) => t.identifier === d.id)) return;
    drag = null;
    if (e.type === 'touchcancel' || !d.driving || !d.list) return;
    const now = performance.now();
    const recent = d.samples.filter((s) => now - s.t < 100);
    const [first, last] = [recent[0], recent.at(-1)];
    if (first && last && last.t > first.t) startGlide(d.list, (first.y - last.y) / (last.t - first.t));
  };
  // A sideways scroll under the finger (a code block): the browser is scrolling, and this drag is its.
  const onScroll = (e: Event) => {
    if (drag && !drag.driving && e.target instanceof Element && e.target !== drag.list && e.target.contains(drag.target) && e.target.scrollLeft !== 0) leave(false);
  };
  const onPop = () => note('popstate');

  const passive = { passive: true, capture: true } as const;
  document.addEventListener('touchstart', onStart, passive);
  document.addEventListener('touchmove', onMove, passive);
  document.addEventListener('touchend', onEnd, passive);
  document.addEventListener('touchcancel', onEnd, passive);
  document.addEventListener('scroll', onScroll, passive);
  window.addEventListener('popstate', onPop);
  return () => {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(glide);
    document.removeEventListener('touchstart', onStart, passive);
    document.removeEventListener('touchmove', onMove, passive);
    document.removeEventListener('touchend', onEnd, passive);
    document.removeEventListener('touchcancel', onEnd, passive);
    document.removeEventListener('scroll', onScroll, passive);
    window.removeEventListener('popstate', onPop);
  };
}
