import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachImageZoom, moveZoom } from './imageZoom';

const bounds = { stage: { width: 400, height: 800 }, image: { width: 360, height: 700 }, maxScale: 5 };
const origin = { x: 0, y: 0 };

describe('moveZoom', () => {
  it('keeps the image point under the fingers in place while pinching', () => {
    const at = { x: 50, y: -80 };
    const next = moveZoom({ scale: 2, x: 10, y: 20 }, at, at, 1.5, bounds);
    expect(next.scale).toBe(3);
    expect((at.x - next.x) / next.scale).toBeCloseTo((at.x - 10) / 2);
    expect((at.y - next.y) / next.scale).toBeCloseTo((at.y - 20) / 2);
  });

  it('stays between the fitted size and the maximum, and recentres when fitted', () => {
    expect(moveZoom({ scale: 2, x: 100, y: 100 }, origin, origin, 0.1, bounds)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(moveZoom({ scale: 4, x: 0, y: 0 }, origin, origin, 10, bounds).scale).toBe(5);
  });

  it('stops a pan at the edge of the image', () => {
    const next = moveZoom({ scale: 2, x: 0, y: 0 }, origin, { x: 9999, y: -9999 }, 1, bounds);
    expect(next).toEqual({ scale: 2, x: (720 - 400) / 2, y: -(1400 - 800) / 2 });
  });
});

describe('attachImageZoom', () => {
  let stage: EventTarget & { style: { cursor: string } };
  let img: { offsetWidth: number; offsetHeight: number; naturalWidth: number; style: { transform: string } };
  let detach: () => void;
  let down: number[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    down = [];
    vi.stubGlobal('window', new EventTarget());
    stage = Object.assign(new EventTarget(), {
      clientWidth: 400, clientHeight: 800, style: { cursor: '' },
      getBoundingClientRect: () => ({ left: 0, right: 400, top: 0, width: 400, height: 800 }),
    });
    img = { offsetWidth: 360, offsetHeight: 700, naturalWidth: 360, style: { transform: '' } };
    detach = attachImageZoom(stage as unknown as HTMLElement, img as unknown as HTMLImageElement);
  });
  afterEach(() => { detach(); vi.runAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  /** Whether the event was kept from the overlay's edge swipe, and from the browser. */
  const touch = (type: string, ...points: Array<[x: number, y: number, id?: number]>) => {
    const touches = points.map(([clientX, clientY, id], i) => ({ clientX, clientY, identifier: id ?? i }));
    const changedTouches = type === 'touchstart' ? touches.filter((t) => !down.includes(t.identifier)) : touches;
    down = touches.map((t) => t.identifier);
    const event = Object.assign(new Event(type, { cancelable: true }), { touches, changedTouches });
    const stop = vi.spyOn(event, 'stopPropagation');
    stage.dispatchEvent(event);
    return { kept: stop.mock.calls.length > 0, prevented: event.defaultPrevented };
  };
  const pinchTo2x = () => {
    touch('touchstart', [150, 400], [250, 400]);
    return touch('touchmove', [100, 400], [300, 400]);
  };

  it('leaves a single finger to the edge swipe until zoomed', () => {
    expect(touch('touchstart', [10, 400])).toEqual({ kept: false, prevented: false });
    expect(touch('touchmove', [90, 400])).toEqual({ kept: false, prevented: true });
    expect(img.style.transform).toBe('');
  });

  describe('in a shell that hides the second finger landing and lifting', () => {
    const hiddenPinch = () => {
      touch('touchstart', [150, 400, 0]);
      touch('touchmove', [150, 400, 0], [250, 400, 1]);
      touch('touchmove', [100, 400, 0], [300, 400, 1]);
      // Finger 1 stays in `touches`.
      touch('touchend', [300, 400, 1]);
    };

    it('pinches all the same, and one finger pans afterwards', () => {
      hiddenPinch();
      expect(img.style.transform).toBe('translate(0px, 0px) scale(2)');
      touch('touchstart', [200, 400, 0], [300, 400, 1]);
      touch('touchmove', [240, 400, 0], [300, 400, 1]);
      expect(img.style.transform).toBe('translate(40px, 0px) scale(2)');
    });

    it('does not take the next pinch for a jump of the finger left over', () => {
      hiddenPinch();
      touch('touchstart', [150, 400, 0], [300, 400, 1]);
      touch('touchmove', [150, 400, 0], [250, 400, 1]);
      expect(img.style.transform).toBe('translate(0px, 0px) scale(2)');
      touch('touchmove', [125, 400, 0], [275, 400, 1]);
      expect(img.style.transform).toBe('translate(0px, 0px) scale(3)');
    });

    it('leaves an unzoomed image alone when one finger drags next to a leftover', () => {
      // Finger 1 was left over before this image opened.
      down = [1];
      touch('touchstart', [200, 400, 0], [300, 400, 1]);
      touch('touchmove', [100, 400, 0], [300, 400, 1]);
      expect(img.style.transform).toBe('');
    });
  });

  it('zooms with two fingers, then pans with the one left down', () => {
    expect(pinchTo2x()).toEqual({ kept: true, prevented: true });
    expect(img.style.transform).toBe('translate(0px, 0px) scale(2)');
    touch('touchend', [300, 400, 1]);
    expect(img.style.transform).toBe('translate(0px, 0px) scale(2)');
    expect(touch('touchmove', [330, 380, 1])).toEqual({ kept: true, prevented: true });
    expect(img.style.transform).toBe('translate(30px, -20px) scale(2)');
  });

  it.each([['left', 10, 1], ['right', 390, -1]])('while zoomed, a drag in from the %s edge belongs to the dismiss swipe', (_edge, x, inward) => {
    pinchTo2x();
    touch('touchend');
    expect(touch('touchstart', [x, 400]).kept).toBe(false);
    expect(touch('touchmove', [x + 20 * inward, 402]).kept).toBe(false);
    // Settled: turning vertical later does not hand the drag to the image.
    expect(touch('touchmove', [x + 20 * inward, 500]).kept).toBe(false);
    expect(img.style.transform).toBe('translate(0px, 0px) scale(2)');
  });

  it('while zoomed, a vertical drag that begins on an edge still pans', () => {
    pinchTo2x();
    touch('touchend');
    touch('touchstart', [10, 400]);
    expect(touch('touchmove', [11, 440])).toEqual({ kept: true, prevented: true });
    expect(img.style.transform).toBe('translate(1px, 40px) scale(2)');
  });

  it('pans with the finger that moves while another one rests on the glass', () => {
    pinchTo2x();
    touch('touchend');
    touch('touchstart', [5, 700]);
    touch('touchstart', [5, 700], [200, 400]);
    touch('touchmove', [6, 701], [220, 390]);
    touch('touchmove', [5, 700], [250, 380]);
    expect(img.style.transform).toBe('translate(50px, -20px) scale(2)');
  });

  it('pinches again once both fingers move', () => {
    pinchTo2x();
    touch('touchend');
    touch('touchstart', [150, 400], [250, 400]);
    touch('touchmove', [125, 400], [275, 400]);
    expect(img.style.transform).toBe('translate(0px, 0px) scale(3)');
  });

  const mouse = (target: EventTarget, type: string, clientX: number, clientY: number, extra: object = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { clientX, clientY, button: 0, buttons: 1, ...extra });
    target.dispatchEvent(event);
    return event;
  };
  const wheelIn = () => mouse(stage, 'wheel', 200, 400, { deltaY: -100 });

  it('zooms at the pointer with the wheel, and back to the fitted size', () => {
    expect(wheelIn().defaultPrevented).toBe(true);
    expect(img.style.transform).toContain(`scale(${Math.exp(0.2)})`);
    expect(stage.style.cursor).toBe('grab');
    mouse(stage, 'wheel', 200, 400, { deltaY: 100 });
    mouse(stage, 'wheel', 200, 400, { deltaY: 100 });
    expect(img.style.transform).toBe('');
    expect(stage.style.cursor).toBe('');
  });

  it('pans with a mouse drag once zoomed, and keeps its click from closing the overlay', () => {
    expect(mouse(stage, 'mousedown', 200, 400).defaultPrevented).toBe(false);
    for (let i = 0; i < 5; i++) wheelIn();
    const zoomed = img.style.transform;
    mouse(stage, 'mousedown', 200, 400);
    mouse(window, 'mousemove', 230, 380);
    expect(img.style.transform).toMatch(/^translate\(30px, -20px\)/);
    expect(img.style.transform).not.toBe(zoomed);
    mouse(window, 'mouseup', 230, 380);
    expect(mouse(window, 'click', 230, 380).defaultPrevented).toBe(true);
    vi.runAllTimers();
    expect(mouse(window, 'click', 230, 380).defaultPrevented).toBe(false);
    mouse(window, 'mousemove', 300, 300);
    expect(img.style.transform).toMatch(/^translate\(30px, -20px\)/);
  });

  it('leaves a press that does not move as a click', () => {
    wheelIn();
    mouse(stage, 'mousedown', 200, 400);
    mouse(window, 'mousemove', 201, 401);
    mouse(window, 'mouseup', 201, 401);
    expect(mouse(window, 'click', 201, 401).defaultPrevented).toBe(false);
  });
});
