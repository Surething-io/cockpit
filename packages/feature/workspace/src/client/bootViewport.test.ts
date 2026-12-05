import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

// iOS zooms the page in when an input under 16px gets focus, and the desktop
// layout (fixed three-panel width, translateX panels) stays zoomed and off by
// one panel afterwards. The app's inputs are 14px by design, and the composer
// draws its text on a layer behind the textarea, so raising font sizes would
// misalign it. boot.js instead tells iOS not to auto-zoom: maximum-scale=1.
// iOS still lets the user pinch-zoom (it has ignored that limit since iOS 10);
// Android does not auto-zoom on focus but WOULD lose pinch-zoom, so it is left alone.

const boot = readFileSync(new URL('../../../../../public/boot.js', import.meta.url), 'utf8');
const BASE = 'width=device-width, initial-scale=1';

function viewportAfterBoot(userAgent: string, maxTouchPoints = 0): string {
  const meta = { content: BASE };
  const document = {
    documentElement: { classList: { add() {} } },
    querySelector: (selector: string) => (selector === 'meta[name="viewport"]' ? meta : null),
  };
  const window = { location: { pathname: '/', search: '' }, self: 1, top: 1, matchMedia: () => ({ matches: false }) };
  const navigator = { userAgent, maxTouchPoints, clipboard: {} };
  runInNewContext(boot, { navigator, document, window, localStorage: { getItem: () => null, removeItem() {} } });
  return meta.content;
}

describe('boot.js viewport on touch devices', () => {
  it('stops iOS from zooming in on a focused input (iPhone and iPadOS)', () => {
    expect(viewportAfterBoot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15')).toBe(`${BASE}, maximum-scale=1`);
    // iPadOS reports a desktop Mac user agent; the touch points give it away.
    expect(viewportAfterBoot('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5)).toBe(`${BASE}, maximum-scale=1`);
  });

  it('leaves Android and desktop alone, so pinch-zoom keeps working there', () => {
    expect(viewportAfterBoot('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile')).toBe(BASE);
    expect(viewportAfterBoot('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0')).toBe(BASE);
  });
});
