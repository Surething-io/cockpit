import { beginEdgeDrag, type EdgeDrag } from './overlayDismiss';

/**
 * Zoom and pan for a full-screen image: pinch and one finger on a touch screen, wheel (or trackpad
 * pinch) and drag with a mouse.
 *
 * The transform is written straight to the element, never through React state, so a gesture does
 * not re-render on every frame. The image is centred in its stage and scales about its centre.
 */

const MIN_ZOOM = 1;
/** Screenshots are often far larger than the screen: always allow at least 2 CSS px per image px. */
const MAX_ZOOM = 5;
const MAX_PIXEL_RATIO = 2;
/** A finger that moved less than this since it landed is resting (say, the hand holding the phone). */
const FINGER_SLOP = 6;
/** A mouse press that moved less than this is a click. */
const DRAG_SLOP = 3;

interface Point { x: number; y: number }
export interface ZoomState extends Point { scale: number }
interface ZoomBounds {
  /** Stage and unscaled image size, in CSS px. */
  stage: { width: number; height: number };
  image: { width: number; height: number };
  maxScale: number;
}

/** An image larger than the stage never leaves a gap at an edge; a smaller one stays centred. */
function clampZoom(state: ZoomState, { stage, image, maxScale }: ZoomBounds): ZoomState {
  const scale = Math.min(maxScale, Math.max(MIN_ZOOM, state.scale));
  const limit = (value: number, size: number, room: number) => {
    const slack = Math.max(0, (size * scale - room) / 2);
    return Math.min(slack, Math.max(-slack, value)) || 0;
  };
  return { scale, x: limit(state.x, image.width, stage.width), y: limit(state.y, image.height, stage.height) };
}

/** Move by `from` → `to` (relative to the stage centre), scaling by `ratio` about the fingers. */
export function moveZoom(state: ZoomState, from: Point, to: Point, ratio: number, bounds: ZoomBounds): ZoomState {
  const scale = Math.min(bounds.maxScale, Math.max(MIN_ZOOM, state.scale * ratio));
  const applied = scale / state.scale;
  return clampZoom({ scale, x: to.x - (from.x - state.x) * applied, y: to.y - (from.y - state.y) * applied }, bounds);
}

/**
 * Listen on `stage`, transform `img`. At 1x a single finger is left alone. Once zoomed it pans,
 * except that a sideways drag in from a screen edge always belongs to the overlay's dismiss swipe.
 *
 * Once zoomed, only fingers that move take part: two of them pinch, one pans even while another
 * rests on the glass. At 1x there is nothing to pan, so any two fingers pinch.
 *
 * Some Android shells hide a second finger's touchdown, and its lift. Such a finger first shows up
 * in a touchmove, and stays in `touches` afterwards until the next one takes over its identifier.
 */
export function attachImageZoom(stage: HTMLElement, img: HTMLImageElement): () => void {
  let state: ZoomState = { scale: 1, x: 0, y: 0 };
  /**
   * Where each finger landed, where it was last seen, and whether it takes part. `left`: another one
   * has lifted since it last moved. `stale`: left over from an earlier gesture, perhaps long gone.
   */
  interface Finger { landed: Point; at: Point; active: boolean; left?: boolean; stale?: boolean }
  let fingers = new Map<number, Finger>();
  /** A finger that landed on an edge, until the drag proves to be the image's. */
  let edgeDrag: EdgeDrag | null = null;
  let dismissing = false;
  let drag: { from: Point; at: Point; moved: boolean } | null = null;

  /** Relative to the stage centre. */
  const toPoint = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const rect = stage.getBoundingClientRect();
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  };
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const bounds = (): ZoomBounds => ({
    stage: { width: stage.clientWidth, height: stage.clientHeight },
    image: { width: img.offsetWidth, height: img.offsetHeight },
    maxScale: Math.max(MAX_ZOOM, img.offsetWidth ? MAX_PIXEL_RATIO * img.naturalWidth / img.offsetWidth : 0),
  });
  const showCursor = () => { stage.style.cursor = state.scale === 1 ? '' : drag ? 'grabbing' : 'grab'; };
  const apply = (next: ZoomState) => {
    state = next;
    img.style.transform = state.scale === 1 ? '' : `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
    showCursor();
  };

  const onStart = (e: TouchEvent) => {
    const touches = Array.from(e.touches);
    const landing = new Set(Array.from(e.changedTouches, (touch) => touch.identifier));
    fingers = new Map(touches.map((touch) => {
      const at = toPoint(touch);
      const before = fingers.get(touch.identifier);
      const stale = !landing.has(touch.identifier) && (!before || before.left || before.stale);
      return [touch.identifier, { landed: at, at, active: !stale && (touches.length === 1 || state.scale === 1), stale }];
    }));
    // Always let through: the edge swipe has to see a drag begin, and another finger ends it.
    edgeDrag = beginEdgeDrag(e, stage.getBoundingClientRect());
    dismissing = false;
  };
  const onMove = (e: TouchEvent) => {
    e.preventDefault();
    if (edgeDrag) {
      const owner = edgeDrag.move(e);
      if (owner !== 'content') { dismissing = owner === 'overlay'; return; }
      edgeDrag = null;
      // It turned into a pinch halfway: the overlay has to see that to spring back.
      if (dismissing) return;
    }
    if (e.touches.length === 1 && state.scale === 1) return;
    e.stopPropagation();
    // A finger whose touchdown was hidden: everything is measured from here on.
    let landed = false;
    for (const touch of Array.from(e.touches)) {
      const finger = fingers.get(touch.identifier);
      const at = toPoint(touch);
      if (finger && !(finger.stale && distance(finger.landed, at) > FINGER_SLOP)) continue;
      fingers.set(touch.identifier, { landed: at, at, active: true });
      landed = true;
    }
    if (landed) {
      for (const touch of Array.from(e.touches)) fingers.get(touch.identifier)!.at = toPoint(touch);
      return;
    }
    const moving: Array<{ from: Point; to: Point }> = [];
    for (const touch of Array.from(e.touches)) {
      const finger = fingers.get(touch.identifier);
      if (!finger) continue;
      const from = finger.at;
      finger.at = toPoint(touch);
      finger.active ||= distance(finger.landed, finger.at) > FINGER_SLOP;
      if (distance(from, finger.at) > 0) finger.left = false;
      if (finger.active) moving.push({ from, to: finger.at });
    }
    if (moving.length === 0) return;
    const [a, b = a] = moving;
    const middle = (p: Point, q: Point) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
    const before = distance(a.from, b.from);
    const ratio = before > 0 ? distance(a.to, b.to) / before : 1;
    apply(moveZoom(state, middle(a.from, b.from), middle(a.to, b.to), ratio, bounds()));
  };
  // Lifting one of two fingers goes on as a pan from where the other one is.
  const onEnd = (e: TouchEvent) => {
    if (edgeDrag?.endedBy(e)) edgeDrag = null;
    const left = new Set(Array.from(e.touches, (touch) => touch.identifier));
    for (const id of fingers.keys()) if (!left.has(id)) fingers.delete(id);
    for (const finger of fingers.values()) finger.left = true;
    if (fingers.size === 1) for (const finger of fingers.values()) finger.active = true;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const at = toPoint(e);
    // Capped so one mouse notch is a step, while a trackpad stays continuous.
    apply(moveZoom(state, at, at, Math.exp(-Math.max(-20, Math.min(20, e.deltaY)) / 100), bounds()));
  };
  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || state.scale === 1) return;
    // Or the browser starts dragging the picture itself.
    e.preventDefault();
    const at = toPoint(e);
    drag = { from: at, at, moved: false };
    showCursor();
  };
  const onMouseMove = (e: MouseEvent) => {
    if (!drag) return;
    // The button was released outside the window.
    if (e.buttons === 0) { drag = null; showCursor(); return; }
    const to = toPoint(e);
    drag.moved ||= distance(drag.from, to) > DRAG_SLOP;
    if (!drag.moved) return;
    apply(moveZoom(state, drag.at, to, 1, bounds()));
    drag.at = to;
  };
  const swallowClick = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
  const onMouseUp = (e: MouseEvent) => {
    if (e.button !== 0 || !drag) return;
    // A drag released beside the image still ends in a click there, which would close the overlay.
    if (drag.moved) {
      window.addEventListener('click', swallowClick, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallowClick, { capture: true }), 0);
    }
    drag = null;
    showCursor();
  };
  // Rotating the phone changes both sizes.
  const onResize = () => apply(clampZoom(state, bounds()));

  stage.addEventListener('touchstart', onStart, { passive: true });
  stage.addEventListener('touchmove', onMove, { passive: false });
  stage.addEventListener('touchend', onEnd, { passive: true });
  stage.addEventListener('touchcancel', onEnd, { passive: true });
  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('resize', onResize);
  return () => {
    stage.removeEventListener('touchstart', onStart);
    stage.removeEventListener('touchmove', onMove);
    stage.removeEventListener('touchend', onEnd);
    stage.removeEventListener('touchcancel', onEnd);
    stage.removeEventListener('wheel', onWheel);
    stage.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('resize', onResize);
  };
}
