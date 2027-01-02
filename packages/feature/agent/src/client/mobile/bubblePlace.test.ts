import { describe, expect, it } from 'vitest';
import { PHONE_BUBBLE, PHONE_BUBBLE_MARGIN, bubbleTop } from './bubblePlace';

describe('the phone bubble', () => {
  it('stays inside its area and off the jump buttons wherever there is room, for any place asked for', () => {
    for (const height of [200, 330, 500, 720]) {
      for (const half of [0, 30, 90, 150]) {
        const rail = half ? { top: height / 2 - half, bottom: height / 2 + half } : null;
        const room = !rail || rail.top >= PHONE_BUBBLE + 2 * PHONE_BUBBLE_MARGIN;
        for (let bottom = -200; bottom <= height + 200; bottom += 7) {
          const top = bubbleTop(bottom, height, rail);
          const at = JSON.stringify({ height, rail, bottom, top });
          expect(top >= PHONE_BUBBLE_MARGIN && top + PHONE_BUBBLE + PHONE_BUBBLE_MARGIN <= height, at).toBe(true);
          if (rail && room) expect(top + PHONE_BUBBLE <= rail.top || top >= rail.bottom, at).toBe(true);
        }
      }
    }
  });

  it('goes to the nearer side of the jump buttons', () => {
    const rail = { top: 200, bottom: 300 };
    expect(bubbleTop(500 - PHONE_BUBBLE - 210, 500, rail)).toBe(200 - PHONE_BUBBLE - PHONE_BUBBLE_MARGIN);
    expect(bubbleTop(500 - PHONE_BUBBLE - 280, 500, rail)).toBe(300 + PHONE_BUBBLE_MARGIN);
  });
});
