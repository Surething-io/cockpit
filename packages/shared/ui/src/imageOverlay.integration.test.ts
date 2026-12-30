// How a full-screen image is zoomed and closed on a phone. Which element gets a finger, and whether
// a tap becomes a click, is the browser's decision, so real touches are sent to one.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../constraints/findBrowser';
import { sleep, startTouchPage, type Fingers, type TouchPage } from '../../../../constraints/touchPage';

const browser = findBrowser();
const APP = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ImageOverlay, ZoomableImage } from './ZoomableImage';
const src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="teal"/></svg>');
function App() {
  const [open, setOpen] = useState(true);
  return open && <ImageOverlay onClose={() => setOpen(false)}><ZoomableImage src={src} /></ImageOverlay>;
}
createRoot(document.getElementById('root')).render(<App />);`;
const CSS = `body { margin: 0 } .fixed { position: fixed } .absolute { position: absolute } .inset-0 { inset: 0 } .flex { display: flex }
  .items-center { align-items: center } .justify-center { justify-content: center } .overflow-hidden { overflow: hidden }`;

describe.skipIf(!browser)('image overlay', () => {
  let page: TouchPage;
  const touch: TouchPage['touch'] = (type, points) => page.touch(type, points);
  const gesture = (from: Fingers, to: Fingers) => page.gesture(from, to);
  const open = (phone = true) => page.open('document.querySelector("img")?.naturalWidth === 300', phone);
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(100);
  };
  const isOpen = () => page.evaluate('!!document.querySelector("[data-image-overlay]")');
  const box = () => page.evaluate('(({ x, y, width }) => ({ x: Math.round(x), y: Math.round(y), width: Math.round(width) }))(document.querySelector("img").getBoundingClientRect())');
  const zoom = () => gesture([[150, 300], [250, 300]], [[100, 300], [300, 300]]);

  beforeAll(async () => { page = await startTouchPage(browser!, { script: APP, css: CSS, resolveDir: fileURLToPath(new URL('.', import.meta.url)) }); }, 60_000);
  afterAll(() => page?.close());

  it('a tap beside the image does nothing on a phone; a mouse click there closes', async () => {
    await open();
    await touch('touchStart', [[200, 60]]);
    await touch('touchEnd', []);
    await sleep(350);
    expect(await isOpen()).toBe(true);
    await open(false);
    await click(500, 300);
    expect(await isOpen()).toBe(true);
    await click(500, 40);
    expect(await isOpen()).toBe(false);
  }, 30_000);

  it.each([['left', 10, 300], ['right', 390, 100]])('a swipe in from the %s edge closes, fitted or zoomed', async (_edge, from, to) => {
    await open();
    await gesture([[from, 300]], [[to, 300]]);
    expect(await isOpen()).toBe(false);
    await open();
    await zoom();
    expect(await box()).toEqual({ x: -100, y: 0, width: 600 });
    await gesture([[from, 300]], [[to, 300]]);
    expect(await isOpen()).toBe(false);
  }, 30_000);

  it('one finger pans the zoomed image and does not close it', async () => {
    await open();
    await zoom();
    await gesture([[200, 300]], [[260, 300]]);
    expect(await box()).toEqual({ x: -40, y: 0, width: 600 });
    await gesture([[100, 300]], [[390, 300]]);
    expect(await box()).toEqual({ x: 0, y: 0, width: 600 });
    expect(await isOpen()).toBe(true);
  }, 30_000);

  it.each([['fitted', false], ['zoomed', true]])('a finger the browser thinks is still down does not stop the swipe (%s)', async (_state, zoomed) => {
    await open();
    if (zoomed) await zoom();
    await touch('touchStart', [[300, 500]]);
    await touch('touchStart', [[300, 500], [10, 300]]);
    for (let x = 39; x <= 300; x += 29) { await touch('touchMove', [[300, 500], [x, 300]]); await sleep(16); }
    // Some Android shells drop a touchend, leaving that finger in `touches`. CDP can only lift all.
    await page.evaluate(`(() => {
      const target = document.querySelector('img');
      const at = (identifier, clientX, clientY) => new Touch({ identifier, target, clientX, clientY });
      target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [at(0, 300, 500)], changedTouches: [at(1, 300, 300)] }));
    })()`);
    await sleep(350);
    expect(await isOpen()).toBe(false);
  }, 30_000);

  it('a pinch that begins on an edge zooms instead of closing', async () => {
    await open();
    await gesture([[200, 300], [30, 300]], [[330, 300], [10, 300]]);
    expect(await isOpen()).toBe(true);
    expect((await box() as { width: number }).width).toBeGreaterThan(400);
  }, 30_000);

  it('a pinch zooms about the fingers, also when they land beside the image', async () => {
    await open();
    await gesture([[200, 100], [200, 200]], [[200, 50], [200, 250]]);
    // The image point at y=150 (its top edge) stays there, up to where the image fills the screen.
    expect(await box()).toEqual({ x: -100, y: 0, width: 600 });
  }, 30_000);
});
