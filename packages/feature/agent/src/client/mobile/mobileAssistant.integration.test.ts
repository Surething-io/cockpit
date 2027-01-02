// The assistant's bubble shares the page with a sideways page swipe and the system Back: who gets a
// finger, and where Back lands, is the browser's decision, so the whole /m runs in a real one.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../../../constraints/findBrowser';
import { sleep, startTouchPage, type TouchPage } from '../../../../../../constraints/touchPage';

const browser = findBrowser();
const APP = `
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@cockpit/shared-ui';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MobileApp } from './MobileApp';
const assistant = { session: { cwd: '/home', sessionId: 'helper' }, asking: false };
window.fetch = async (url, options) => {
  if (String(url) === '/api/assistant') return Response.json(assistant);
  if (String(url) === '/api/session-by-path') {
    const { sessionId } = JSON.parse(String(options?.body));
    return Response.json({ sessionId, engine: 'claude', totalTurns: 1, startTurnIndex: 0, messages: [
      { id: 'u-' + sessionId, role: 'user', content: 'Question for ' + sessionId }, { id: 'a-' + sessionId, role: 'assistant', content: 'Reply of ' + sessionId } ] });
  }
  return Response.json({}, { status: 404 });
};
const sessions = ['work', 'helper'].map((sessionId, i) => ({ cwd: '/home', sessionId, title: 'Row ' + sessionId, status: 'normal', lastActive: i + 1 }));
createRoot(document.getElementById('root')).render(<I18nextProvider i18n={i18n}><ThemeProvider>
  <MobileApp initialSessions={sessions} initialAssistant={assistant} /></ThemeProvider></I18nextProvider>);
window.bubbles = () => [...document.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label')?.startsWith(i18n.t('assistant.title')));
window.onScreen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && getComputedStyle(el).visibility === 'visible'; };
window.bubble = () => { const b = window.bubbles().find(window.onScreen); if (!b) return null; const r = b.getBoundingClientRect(); return [r.left + 18, r.top + 18]; };
window.popup = () => document.querySelector('[role=dialog][aria-modal=true]');
window.named = (key) => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === i18n.t(key) && window.onScreen(b));
window.page = () => window.onScreen(document.querySelector('[data-session-row]')) ? 'list' : 'chat';
window.box = () => window.popup().querySelector('textarea');`;
// The layout utilities this page stands on; the app's own stylesheet needs the Tailwind build.
const CSS = `* { box-sizing: border-box } body { margin: 0 } button { border: 0; padding: 0 } .absolute { position: absolute } .relative { position: relative }
  .inset-0 { inset: 0 } .top-\\[8\\%\\] { top: 8% } .flex { display: flex } .flex-col { flex-direction: column } .flex-1 { flex: 1 1 0% } .min-h-0 { min-height: 0 } .min-w-0 { min-width: 0 }
  .h-full { height: 100% } .w-full { width: 100% } .w-1\\/2 { width: 50% } .h-\\[100dvh\\] { height: 100dvh } .overflow-clip { overflow: clip } .overflow-hidden { overflow: hidden }
  .overflow-y-auto { overflow-y: auto } .z-20 { z-index: 20 } .z-50 { z-index: 50 } .invisible { visibility: hidden } .opacity-0 { opacity: 0 } .pointer-events-none { pointer-events: none }
  .duration-150 { transition-duration: 150ms } .transition-\\[opacity\\,visibility\\] { transition-property: opacity, visibility } .transition-\\[visibility\\] { transition-property: visibility } .touch-none { touch-action: none } svg { width: 16px; height: 16px }
  .top-1\\/2 { top: 50% } .-translate-y-1\\/2 { transform: translateY(-50%) } .items-center { align-items: center }`;

describe.skipIf(!browser)('the assistant bubble on /m', { retry: 2 }, () => {
  let page: TouchPage;
  const see = async <T,>(expression: string) => await page.evaluate(expression) as T;
  const until = async (expression: string) => {
    for (let i = 0; i < 150; i++) { if (await page.evaluate(expression)) return; await sleep(20); }
    throw new Error(`never true: ${expression}`);
  };
  const bubble = () => see<[number, number]>('window.bubble()');
  const tapBubble = async () => { const at = await bubble(); await page.gesture([at], [at], 1); };
  const open = async (chat: boolean) => {
    await page.open('!!window.bubble?.()');
    if (chat) {
      await page.evaluate('document.querySelector("[data-session-row][href*=work]").click()');
      await until('window.page() === "chat" && !!window.bubble() && document.body.textContent.includes("Reply of work")');
      // Both pages, each with its bubble, are in view until the slide (220ms) ends.
      await sleep(400);
    }
  };

  beforeAll(async () => {
    const utils = { name: 'browser-utils', setup(build: import('esbuild').PluginBuild) {
      // The utils barrel also re-exports server-only filesystem modules.
      build.onLoad({ filter: /shared[/\\]utils[/\\]src[/\\](piPaths|paths)\.ts$/ }, () => ({ contents: '' }));
      const ui = resolve('packages/shared/ui/src/index.ts');
      build.onResolve({ filter: /^@cockpit\/shared-ui$/ }, () => ({ path: 'ui', namespace: 'ui' }));
      build.onLoad({ filter: /.*/, namespace: 'ui' }, () => ({ resolveDir: resolve('packages/shared/ui/src'), contents: `export * from ${JSON.stringify(ui)};
        export { useWebSocket } from ${JSON.stringify(resolve('packages/feature/agent/src/client/__tests__/chatHistoryTransport.ts'))};` }));
    } };
    page = await startTouchPage(browser!, { script: APP, css: CSS, resolveDir: fileURLToPath(new URL('.', import.meta.url)), build: {
      platform: 'browser', plugins: [utils], external: ['fs', 'fs/promises', 'path', 'os', 'crypto', 'module'], loader: { '.css': 'empty' }, logLevel: 'error',
      define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}', 'process.platform': '"browser"' },
    } });
  }, 60_000);
  afterAll(() => page?.close());

  it('opens over the chat; Back folds it, and the draft is still there next time', async () => {
    await open(true);
    await tapBubble();
    await until('!!window.popup()?.textContent.includes("Reply of helper")');
    await page.evaluate(`(() => { const box = window.box(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'half a thought'); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.evaluate('history.back()');
    await until('!window.popup()');
    expect(await see('window.page()')).toBe('chat');
    await tapBubble();
    await until('!!window.popup()');
    expect(await see('window.box().value')).toBe('half a thought');
  }, 30_000);

  it('follows the finger without turning the page or opening, and settles at the right', async () => {
    await open(true);
    const [x, y] = await bubble();
    await page.gesture([[x, y]], [[40, 200]], 12);
    expect(await see('[window.page(), !!window.popup()]')).toEqual(['chat', false]);
    const at = await bubble();
    expect(at[0]).toBe(x);
    expect(at[1]).toBeLessThan(y - 100);
    // On the list, a drag to the left is the swipe to the chat left open there.
    await page.evaluate('history.back()');
    await until('window.page() === "list" && !!window.bubble()');
    await sleep(400);
    const there = await bubble();
    // Moved on one page, moved on both: the same way up from the lower edge.
    expect(there[1]).toBeLessThan(y - 100);
    await page.gesture([there], [[40, there[1]]], 12);
    expect(await see('[window.page(), !!window.popup()]')).toEqual(['list', false]);
    expect((await bubble())[0]).toBe(x);
    // And after a reload.
    expect(Number(await see('localStorage.getItem("cockpit-assistant-bubble-phone")'))).toBeGreaterThan(50);
  }, 30_000);

  it('leaves the page in sight, keeps drags to itself, and a tap beside it folds it', async () => {
    await open(true);
    const at = await bubble();
    await tapBubble();
    await until('!!window.popup()?.textContent.includes("Reply of helper")');
    await sleep(300);
    const [top, right, bottom, composer] = await see<number[]>('(() => { const r = window.popup().getBoundingClientRect(); return [r.top, r.right, r.bottom, document.querySelector("textarea").getBoundingClientRect().top]; })()');
    expect(top).toBeGreaterThan(40);
    // Clear of the page's composer, and of the bubble it came out of.
    expect(bottom).toBeLessThan(composer);
    expect(right).toBeLessThan(at[0] - 18);
    // Inside and beside it, the swipe that would take the chat back to the list.
    await page.gesture([[60, 300]], [[360, 300]], 12);
    await page.gesture([[60, top / 2]], [[360, top / 2]], 12);
    expect(await see('[window.page(), !!window.popup()]')).toEqual(['chat', true]);
    await page.gesture([[200, top / 2]], [[200, top / 2]], 1);
    await until('!window.popup()');
    expect(await see('window.page()')).toBe('chat');
    // The bubble stays where it was, and folds it as well.
    await tapBubble();
    await until('!!window.popup()');
    await sleep(300);
    expect(await see(`document.elementFromPoint(${at}).closest('button').getAttribute('aria-expanded')`)).toBe('true');
    await page.gesture([at], [at], 1);
    await until('!window.popup()');
  }, 30_000);

  it('dims the page and lights it again gradually, and never the bubble or a wrong title', async () => {
    await open(true);
    const at = await bubble();
    // What is painted frame by frame: the scrim's strength, the top bubble's presence, the title.
    await page.evaluate(`window.frames = []; (() => { const scan = () => {
      const fold = document.querySelector('[aria-expanded]:not([aria-haspopup])[aria-label]');
      const scrim = [...document.querySelectorAll('.bg-scrim')].pop();
      const lit = (el) => !!el && getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity === '1';
      window.frames.push({ dim: scrim && getComputedStyle(scrim).visibility === 'visible' ? +getComputedStyle(scrim).opacity : 0,
        bubble: [...document.querySelectorAll('button')].some((b) => { const r = b.getBoundingClientRect(); return Math.abs(r.left + 18 - ${at[0]}) < 1 && Math.abs(r.top + 18 - ${at[1]}) < 1 && lit(b); }),
        moving: document.querySelector('[role=dialog]')?.getAnimations().length ?? 0,
        title: document.querySelector('[role=dialog]')?.textContent.slice(0, 20) ?? '' });
      requestAnimationFrame(scan); }; scan(); })()`);
    const frames = async () => await see<Array<{ dim: number; bubble: boolean; moving: number; title: string }>>('window.frames.splice(0)');
    // Animations wait for the test, which puts them halfway and then at their end: how many frames
    // a machine paints within 180ms says nothing about the page.
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 0 });
    const SCRIM = '[...document.querySelectorAll(".bg-scrim")].pop()';
    const dimHalfway = async () => {
      await until(`${SCRIM}?.getAnimations().length > 0`);
      const dim = await see<number>(`(() => { const scrim = ${SCRIM};
        for (const a of scrim.getAnimations()) a.currentTime = a.effect.getComputedTiming().duration / 2;
        return +getComputedStyle(scrim).opacity; })()`);
      await sleep(100);
      await page.evaluate(`${SCRIM}.getAnimations().forEach((a) => a.finish())`);
      await sleep(100);
      return dim;
    };
    const expectBetween = (dim: number) => { expect(dim).toBeGreaterThan(0.02); expect(dim).toBeLessThan(0.98); };
    await tapBubble();
    await until('!!window.popup()?.textContent.includes("Reply of helper")');
    expectBetween(await dimHalfway());
    const opening = await frames();
    expect(opening.every((f) => f.bubble)).toBe(true);
    expect(opening.filter((f) => f.title && !f.title.startsWith('Row helper'))).toEqual([]);
    await page.gesture([at], [at], 1);
    expectBetween(await dimHalfway());
    const closing = await frames();
    // Scaled or faded, the transcript in the popup flickers in an Android WebView.
    expect([...opening, ...closing].every((f) => f.moving === 0)).toBe(true);
    expect(closing.every((f) => f.bubble)).toBe(true);
    expect(closing.at(-1)!.dim).toBe(0);
  }, 30_000);

  it('goes to its session from the list, one Back away from the list, and opens in the popup there and on the list as anywhere', async () => {
    await open(false);
    await tapBubble();
    await until('!!window.popup()?.textContent.includes("Reply of helper")');
    await sleep(300);
    await page.evaluate('window.named("assistant.goToSession").click()');
    await until('!window.popup() && window.page() === "chat"');
    await sleep(700);
    expect(await see('window.page()')).toBe('chat');
    const opensPopupOver = async (where: string) => {
      await until('!!window.bubble()');
      await tapBubble();
      await until('!!window.popup()?.textContent.includes("Reply of helper")');
      await sleep(300);
      expect(await see('window.page()')).toBe(where);
    };
    await opensPopupOver('chat');
    await page.evaluate('history.back()');
    await until('!window.popup()');
    await sleep(300);
    expect(await see('window.page()')).toBe('chat');
    await page.evaluate('history.back()');
    await until('window.page() === "list"');
    await sleep(400);
    await opensPopupOver('list');
  }, 30_000);
});
