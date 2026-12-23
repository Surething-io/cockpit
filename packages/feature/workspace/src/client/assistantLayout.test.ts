import { describe, expect, it } from 'vitest';
import { BUBBLE, DEFAULT_PLACE, clampPlace, largePanelBox, panelBox, parsePlace, replyTime } from './assistantLayout';

describe('assistant bubble and popup', () => {
  it('stay on screen and apart, wherever the bubble is dragged and however small the window', () => {
    for (const view of [{ width: 1600, height: 1000 }, { width: 1200, height: 700 }, { width: 700, height: 500 }, { width: 360, height: 640 }]) {
      for (let right = -100; right <= view.width + 100; right += 37) {
        for (let bottom = -100; bottom <= view.height + 100; bottom += 37) {
          const place = clampPlace({ right, bottom }, view);
          const left = view.width - place.right - BUBBLE;
          const top = view.height - place.bottom - BUBBLE;
          const at = JSON.stringify({ view, place });
          expect(left >= 0 && top >= 0 && place.right >= 0 && place.bottom >= 0, at).toBe(true);
          const normal = panelBox(place, view);
          const large = largePanelBox(place, view);
          if (large) expect(large.width >= normal.width && large.height >= normal.height, at).toBe(true);
          for (const p of large ? [normal, large] : [normal]) {
            expect(p.left >= 0 && p.top >= 0 && p.left + p.width <= view.width && p.top + p.height <= view.height, at).toBe(true);
            expect(p.height, at).toBeGreaterThan(200);
            const apart = p.left >= left + BUBBLE || p.left + p.width <= left || p.top >= top + BUBBLE || p.top + p.height <= top;
            expect(apart, at).toBe(true);
          }
        }
      }
    }
  });

  it('opens above the default corner at full size', () => {
    expect(panelBox(DEFAULT_PLACE, { width: 1600, height: 1000 })).toEqual({ left: 1160, top: 210, width: 420, height: 640 });
  });

  it('enlarges beside the default corner, and not at all where there is nothing to gain', () => {
    expect(largePanelBox(DEFAULT_PLACE, { width: 1600, height: 1000 })).toEqual({ left: 666, top: 8, width: 860, height: 984 });
    expect(largePanelBox(DEFAULT_PLACE, { width: 360, height: 640 })).toBeNull();
  });

  it('says when the last reply was: the time today, with the date before that', () => {
    const now = new Date(2026, 7, 12, 23, 50);
    expect(replyTime(new Date(2026, 7, 12, 0, 5).getTime(), now, 'en')).toBe('00:05');
    expect(replyTime(new Date(2026, 7, 11, 23, 48).getTime(), now, 'en')).toBe('Aug 11, 23:48');
    expect(replyTime(new Date(2026, 7, 11, 23, 48).getTime(), now, 'zh')).toBe('8月11日 23:48');
  });

  it('ignores a stored place that is not one', () => {
    for (const raw of [null, '', 'x', 'null', '{}', '{"right":"1","bottom":2}']) expect(parsePlace(raw)).toEqual(DEFAULT_PLACE);
    expect(parsePlace('{"right":1,"bottom":2}')).toEqual({ right: 1, bottom: 2 });
  });
});
