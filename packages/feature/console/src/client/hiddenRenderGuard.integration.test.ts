// What a hidden terminal costs is layout, and whether it catches up once shown is paint: both need a
// real browser and the real xterm, whose renderer the guard reaches into.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../../constraints/findBrowser';
import { sleep, startTouchPage, type TouchPage } from '../../../../../constraints/touchPage';

const browser = findBrowser();
const APP = `
import { Terminal } from '@xterm/xterm';
import { attachHiddenRenderGuard } from './hiddenRenderGuard';
const native = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth').get;
window.measured = 0;
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() {
  if (this.classList.contains('xterm-char-measure-element')) window.measured++;
  return native.call(this);
} });
const frames = (n) => new Promise((done) => { const next = () => n-- > 0 ? requestAnimationFrame(next) : done(); next(); });
const box = document.getElementById('root');
window.start = async (guarded, hidden) => {
  box.hidden = hidden;
  const term = new Terminal({ cols: 50, rows: 30, allowProposedApi: true });
  term.open(box);
  if (guarded) attachHiddenRenderGuard(term, box);
  window.term = term;
  await frames(3);
};
window.feed = async (text) => {
  window.measured = 0;
  window.term.reset();
  await new Promise((done) => window.term.write((text + '\\u2714 ').repeat(5) + '\\r\\n' + 'x'.repeat(1000), done));
  // Clearing a selection redraws every row, paused or not, like a reset does.
  window.term.clearSelection();
  await frames(4);
  return window.measured;
};
window.show = async (on) => { box.hidden = !on; await frames(6); return box.querySelector('.xterm-rows').textContent; };`;

describe.skipIf(!browser)('hidden terminal', () => {
  let page: TouchPage;
  const run = async (call: string) => {
    await page.evaluate(`void (window.result = undefined, ${call}.then((value) => { window.result = { value }; }))`);
    while (!await page.evaluate('!!window.result')) await sleep(20);
    return page.evaluate('window.result.value');
  };
  beforeAll(async () => { page = await startTouchPage(browser!, { script: APP, css: '#root { width: 600px; height: 600px }', resolveDir: fileURLToPath(new URL('.', import.meta.url)) }); }, 60_000);
  afterAll(() => page?.close());

  it('measures every cell when xterm is left to itself', async () => {
    await page.open('!!window.start');
    await run('window.start(false, true)');
    expect(await run('window.feed("one")')).toBeGreaterThan(500);
  }, 30_000);

  it('draws nothing while hidden, and everything once shown', async () => {
    await page.open('!!window.start');
    await run('window.start(true, true)');
    expect(await run('window.feed("one")')).toBe(0);
    expect(await run('window.show(true)')).toContain('one✔ one✔');
  }, 30_000);

  it('does the same for one that was folded after being shown', async () => {
    await page.open('!!window.start');
    await run('window.start(true, false)');
    await run('window.feed("one")');
    expect(await run('window.show(true)')).toContain('one✔ one✔');
    await run('window.show(false)');
    expect(await run('window.feed("two")')).toBe(0);
    expect(await run('window.show(true)')).toContain('two✔ two✔');
  }, 30_000);
});
