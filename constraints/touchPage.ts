// A page in a headless browser that takes real touches, for tests of what the browser itself
// decides: which element gets a finger, whether it scrolls, whether a tap becomes a click.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type BuildOptions } from 'esbuild';

/** The app's own rule for the page itself. Without it Chrome on Linux takes a sideways swipe as Back. */
const PAGE_CSS = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8').match(/^html, body \{[^}]*overscroll-behavior[^}]*\}/m)?.[0];
if (!PAGE_CSS) throw new Error('globals.css no longer says how the page overscrolls');

type Reply = { result?: { result?: { value?: unknown } } };
export type Fingers = Array<[number, number]>;
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startTouchPage(browser: string, app: { script: string; resolveDir: string; css: string; build?: BuildOptions }) {
  const directory = await mkdtemp(join(tmpdir(), 'cockpit-touch-page-'));
  const bundle = await build({
    stdin: { contents: app.script, loader: 'tsx', resolveDir: app.resolveDir },
    bundle: true, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' }, ...app.build, write: false,
  });
  const server: Server = createServer((req, res) => {
    const script = req.url === '/app.js';
    res.setHeader('content-type', script ? 'text/javascript' : 'text/html; charset=utf-8');
    res.end(script ? bundle.outputFiles![0].text : `<!doctype html><meta name="viewport" content="width=device-width"><style>${PAGE_CSS} ${app.css}</style><body><div id="root"></div><script src="/app.js"></script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const chrome: ChildProcess = spawn(browser, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run', '--password-store=basic', '--use-mock-keychain',
    '--remote-debugging-port=0', `--user-data-dir=${join(directory, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
  let port = '';
  while (!port) { await sleep(25); port = await readFile(join(directory, 'profile/DevToolsActivePort'), 'utf8').then((text) => text.split('\n')[0], () => ''); }

  let socket: WebSocket | undefined;
  let sequence = 0;
  const pending = new Map<number, (reply: Reply) => void>();
  const send = (method: string, params: object = {}) => new Promise<Reply>((resolve) => {
    pending.set(++sequence, resolve);
    socket!.send(JSON.stringify({ id: sequence, method, params }));
  });
  const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  /** `touchEnd` lifts every finger and takes no points. */
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Fingers) =>
    send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  return {
    send, evaluate, touch,
    async gesture(from: Fingers, to: Fingers, steps = 8) {
      await touch('touchStart', from);
      for (let step = 1; step <= steps; step++) {
        await touch('touchMove', from.map(([x, y], i) => [x + (to[i][0] - x) * step / steps, y + (to[i][1] - y) * step / steps]));
        await sleep(16);
      }
      await touch('touchEnd', []);
      await sleep(350);
    },
    /** In a tab of its own: after a two-finger gesture the emulation delivers no touch to the next page. */
    async open(ready: string, phone = true) {
      socket?.close();
      const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json() as { webSocketDebuggerUrl: string };
      const opened = new WebSocket(tab.webSocketDebuggerUrl);
      await new Promise((resolve) => opened.addEventListener('open', resolve));
      opened.addEventListener('message', (event) => {
        const reply = JSON.parse(String(event.data));
        pending.get(reply.id)?.(reply);
        pending.delete(reply.id);
      });
      socket = opened;
      await send('Emulation.setDeviceMetricsOverride', { width: phone ? 400 : 1000, height: 600, deviceScaleFactor: 1, mobile: phone });
      await send('Emulation.setTouchEmulationEnabled', { enabled: phone });
      // The machine's own setting would decide otherwise, and some CI images turn motion off.
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await send('Page.navigate', { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
      for (let i = 0; i < 200; i++) { if (await evaluate(ready)) return; await sleep(25); }
      throw new Error(`never true: ${ready}`);
    },
    async close() {
      socket?.close();
      const closed = new Promise((resolve) => chrome.once('close', resolve));
      chrome.kill();
      await closed;
      server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
export type TouchPage = Awaited<ReturnType<typeof startTouchPage>>;
