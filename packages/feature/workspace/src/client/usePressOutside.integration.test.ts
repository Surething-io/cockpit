// The assistant popup folds when the person presses outside it, and only then. A project
// opened for the first time takes focus as it loads, which used to count as a press: the
// popup folded under someone working through the links in it. Real presses, focus and
// iframes decide this, so it runs in a browser.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../../constraints/findBrowser';

const browser = findBrowser();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// The popup is the top 100 px; below it the project, whose lower half embeds a page.
const PAGES: Record<string, string> = {
  '/': `<body style="margin:0"><div id="popup" style="height:100px">popup</div><div id="slot"></div>
    <script>window.folds = 0; const inside = { current: false };
    press.watchPressOutside(window, inside, () => { window.folds++; });
    document.getElementById('popup').addEventListener('pointerdown', () => { inside.current = true; });
    window.openProject = () => { slot.innerHTML = '<iframe src="/project" style="border:0;width:400px;height:400px"></iframe>'; };</script>`,
  '/project': `<body style="margin:0"><textarea id="composer" style="display:block;height:190px"></textarea>
    <iframe src="/embedded" style="border:0;width:400px;height:190px"></iframe>
    <script>press.reportPresses(window); composer.focus();</script>`,
  '/embedded': '<body>embedded',
};

describe.skipIf(!browser)('a press outside the popup', () => {
  let directory: string;
  let server: Server;
  let chrome: ChildProcess;
  let socket: WebSocket;
  let sequence = 0;
  const pending = new Map<number, (reply: { result?: { result?: { value?: unknown } } }) => void>();
  const send = (method: string, params: object = {}) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    pending.set(++sequence, resolve);
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  const until = async (expression: string) => {
    for (let i = 0; i < 200; i++) { if (await evaluate(expression)) return; await sleep(25); }
    throw new Error(`never true: ${expression}`);
  };
  const press = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(150);
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cockpit-press-outside-'));
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL('./usePressOutside.ts', import.meta.url))],
      bundle: true, write: false, format: 'iife', globalName: 'press', define: { 'process.env.NODE_ENV': '"development"' },
    });
    server = createServer((req, res) => {
      const script = req.url === '/press.js';
      res.setHeader('content-type', script ? 'text/javascript' : 'text/html');
      res.end(script ? bundle.outputFiles[0].text : `<!doctype html><script src="/press.js"></script>${PAGES[req.url!] ?? ''}`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    chrome = spawn(browser!, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run', '--password-store=basic', '--use-mock-keychain',
      '--remote-debugging-port=0', `--user-data-dir=${join(directory, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
    let port = '';
    while (!port) { await sleep(25); port = await readFile(join(directory, 'profile/DevToolsActivePort'), 'utf8').then((text) => text.split('\n')[0], () => ''); }
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    socket = new WebSocket(pages.find((page) => page.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    socket.addEventListener('message', (event) => {
      const reply = JSON.parse(String(event.data));
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    });
  }, 60_000);
  afterAll(async () => {
    socket?.close();
    if (chrome) { const closed = new Promise((resolve) => chrome.once('close', resolve)); chrome.kill(); await closed; }
    server?.close();
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  beforeEach(async () => {
    await send('Page.navigate', { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
    await until('document.readyState === "complete" && typeof openProject === "function"');
    await press(20, 50);
    await evaluate('openProject()');
    await until('document.activeElement.tagName === "IFRAME" && frames[0].document.activeElement.id === "composer" && frames[0].document.readyState === "complete"');
    await sleep(150);
  }, 30_000);

  it('is not a project that takes focus as it loads, nor a press in the popup', async () => {
    expect(await evaluate('folds')).toBe(0);
    await press(20, 50);
    expect(await evaluate('folds')).toBe(0);
  }, 30_000);

  it('is one in the project, even when the project already has the focus', async () => {
    await press(20, 150);
    expect(await evaluate('folds')).toBe(1);
  }, 30_000);

  it('is one in a page embedded in the project', async () => {
    await press(20, 400);
    expect(await evaluate('folds')).toBe(1);
  }, 30_000);

  it('is one elsewhere in the workspace window', async () => {
    await press(600, 300);
    expect(await evaluate('folds')).toBe(1);
  }, 30_000);
});
