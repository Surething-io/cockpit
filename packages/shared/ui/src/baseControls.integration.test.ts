// The keyboard and closing rules of Dialog, Button, confirm() and toast(). Focus, Escape order
// and implicit form submission are the browser's, so this runs in one.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../constraints/findBrowser';

const browser = findBrowser();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const APP = `
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { TextField, focusFirstInvalid } from './TextField';
import { TocSidebar } from './TocSidebar';
import { confirm, toast } from './Toast';
Object.assign(window, { confirmBox: confirm, toast, submits: 0, olderClosed: 0, focusFirstInvalid, canClose: null });
const variant = new URLSearchParams(location.search).get('v');
// An older modal under the dialog, listening the way useEscToClose does.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.olderClosed++; });
// The contents list beside its text, inside a page that scrolls too. 'toc-page': the text has no height of its own.
function Toc() {
  const text = useRef(null);
  return <div id="outer" style={{ height: 300, overflow: 'auto' }}><div style={{ height: 200 }} />
    <div style={{ display: 'flex', height: variant === 'toc' ? 250 : 'auto' }}>
      <TocSidebar content={'# One\\n# Two'} containerRef={text} defaultCollapsed={variant === 'toc-narrow'} />
      <div id="text" ref={text} style={{ overflow: 'auto', flex: 1 }}>
        <h1 data-source-start="1" style={{ height: 600, margin: 0 }}>One</h1><h1 id="two" data-source-start="2" style={{ height: 600, margin: 0 }}>Two</h1>
      </div></div><div style={{ height: 900 }} /></div>;
}
function App() {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [text, setText] = useState('');
  window.setPending = setPending;
  return <>
    <button id="opener" onClick={() => setOpen(true)}>open</button>
    {open && <Dialog title="T" pending={pending} onClose={() => setOpen(false)} canClose={() => window.canClose ? window.canClose() : !text || confirm('lost?')}
      footer={(close) => <><Button id="cancel" onClick={close}>Cancel</Button><Button id="save" type="submit" form="f" pending={pending}>Save</Button></>}>
      <form id="f" onSubmit={(e) => { e.preventDefault(); window.submits++; }}>
        {variant === 'hidden' && <><input type="hidden" /><input type="file" style={{ display: 'none' }} /></>}
        <TextField id="name" label="Name" autoFocus={variant === 'autofocus'} value={text} onChange={(e) => setText(e.target.value)} />
        <TextField id="bad" label="Bad" defaultValue="" error="Fix it" />
      </form></Dialog>}
    {variant?.startsWith('toc') && <Toc />}
  </>;
}
createRoot(document.getElementById('root')).render(<App />);`;

describe.skipIf(!browser)('base controls', () => {
  let directory: string;
  let server: Server;
  let chrome: ChildProcess;
  let socket: WebSocket;
  let sequence = 0;
  type Reply = { result?: { result?: { value?: unknown } } };
  const pending = new Map<number, (reply: Reply) => void>();
  const send = (method: string, params: object = {}) => new Promise<Reply>((resolve) => {
    pending.set(++sequence, resolve);
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
  const until = async (expression: string) => {
    for (let i = 0; i < 200; i++) { if (await evaluate(expression)) return; await sleep(25); }
    throw new Error(`never true: ${expression}`);
  };
  const key = async (name: 'Enter' | 'Escape' | 'Tab', modifiers = 0, repeats = 0) => {
    const code = { Enter: 13, Escape: 27, Tab: 9 }[name];
    for (let i = 0; i <= repeats; i++) await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, modifiers, autoRepeat: i > 0, ...(name === 'Enter' ? { text: '\r' } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code, modifiers });
    await sleep(60);
  };
  const type = async (text: string) => { await send('Input.insertText', { text }); await sleep(30); };
  const focused = () => evaluate('document.activeElement.id');
  const DIALOG = '!!document.querySelector("[role=dialog]")';
  const CONFIRM = '!!document.querySelector("[role=alertdialog]")';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cockpit-base-controls-'));
    const bundle = await build({
      stdin: { contents: APP, loader: 'tsx', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
    });
    const css = '.fixed { position: fixed } .inset-0 { inset: 0 } @keyframes confirmFadeOut { to { opacity: 0 } }';
    server = createServer((req, res) => {
      const script = req.url === '/app.js';
      res.setHeader('content-type', script ? 'text/javascript' : 'text/html; charset=utf-8');
      res.end(script ? bundle.outputFiles[0].text : req.url === '/start' ? '<!doctype html><meta name="viewport" content="width=device-width"><body>start' : `<!doctype html><meta name="viewport" content="width=device-width"><style>${css}</style><body><div id="root"></div><script src="/app.js"></script>`);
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
  /** Opens the dialog with the keyboard, one page after /start. */
  const open = async (variant = '', { width = 1000, touch = false } = {}) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('Page.navigate', { url: `${origin}/start` });
    await until('location.pathname === "/start" && document.readyState === "complete"');
    // On the blank page: a dialog still open on the last one would give its history entry back.
    await send('Emulation.setDeviceMetricsOverride', { width, height: 600, deviceScaleFactor: 1, mobile: touch });
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
    await send('Page.navigate', { url: `${origin}/?v=${variant}` });
    await until('location.pathname === "/" && document.readyState === "complete" && !!document.getElementById("opener")');
    await key('Tab');
    await key('Enter');
    // Shown is not ready: the focus, and on a touch screen the entry that answers Back, come a render later.
    await until(`${DIALOG} && document.querySelector("[role=dialog]").contains(document.activeElement)${touch ? ' && !!history.state?.cockpitOverlay' : ''}`);
  };
  /** Until the page has answered it; one that leaves the page ends the wait as well. */
  const back = async () => {
    await send('Runtime.evaluate', { awaitPromise: true, expression: 'new Promise((done) => { addEventListener("popstate", () => setTimeout(done), { once: true }); history.back(); })' });
    await sleep(200);
  };
  beforeEach(() => open(), 30_000);

  it('a contents entry scrolls the text to its heading and leaves the page around it alone', async () => {
    await open('toc');
    await key('Escape');
    await evaluate('[...document.querySelectorAll("nav button")].at(-1).click()');
    await until('document.getElementById("text").scrollTop === 600');
    expect(await evaluate('document.getElementById("outer").scrollTop')).toBe(0);
  });

  it('remembers whether the contents are folded, apart for hosts that start folded', async () => {
    const shown = '!!document.querySelector("nav")';
    const toggle = 'document.querySelector("#outer button").click()';
    await open('toc');
    expect(await evaluate(shown)).toBe(true);
    await evaluate(toggle);
    await until(`!${shown}`);
    await open('toc');
    expect(await evaluate(shown)).toBe(false);
    await evaluate(toggle);
    await until(shown);
    await open('toc-narrow');
    expect(await evaluate(shown)).toBe(false);
    await evaluate(toggle);
    await until(shown);
    await open('toc-narrow');
    expect(await evaluate(shown)).toBe(true);
  }, 30_000);

  it('a contents entry scrolls the page when the text has no height of its own', async () => {
    await open('toc-page');
    await key('Escape');
    await evaluate('[...document.querySelectorAll("nav button")].at(-1).click()');
    await until('document.getElementById("outer").scrollTop === 800');
  });

  it('focus enters at the first field, stays inside, and goes back to the opener on Escape', async () => {
    expect(await focused()).toBe('name');
    for (let i = 0; i < 9; i++) {
      await key('Tab');
      expect(await evaluate('document.querySelector("[role=dialog]").contains(document.activeElement)')).toBe(true);
    }
    await key('Escape');
    expect(await evaluate(DIALOG)).toBe(false);
    expect(await focused()).toBe('opener');
    expect(await evaluate('olderClosed')).toBe(0);
  }, 30_000);

  it('unsaved input is asked about once, and "Cancel" with Enter keeps it', async () => {
    await type('abc');
    await key('Escape');
    await until(CONFIRM);
    await evaluate('document.querySelector("[role=alertdialog] [data-action=cancel]").focus()');
    await key('Enter');
    await until(`!(${CONFIRM})`);
    expect(await evaluate(DIALOG)).toBe(true);
    await evaluate('document.getElementById("cancel").click()');
    await until(CONFIRM);
    await key('Escape');
    await until(`!(${CONFIRM})`);
    expect(await evaluate(DIALOG)).toBe(true);
    await key('Escape');
    await until(CONFIRM);
    await key('Enter');
    await until(`!(${DIALOG})`);
  }, 30_000);

  it('Escape on a question asked from inside the dialog answers only the question', async () => {
    await evaluate('void confirmBox("sure?")');
    await until(CONFIRM);
    await evaluate('document.activeElement.blur()');
    await key('Escape');
    await until(`!(${CONFIRM})`);
    expect(await evaluate(DIALOG)).toBe(true);
  }, 30_000);

  it('a running submit keeps the focus and the dialog, and is not sent twice', async () => {
    await key('Enter');
    expect(await evaluate('submits')).toBe(1);
    await evaluate('document.getElementById("save").focus(); setPending(true)');
    await until('document.getElementById("save").getAttribute("aria-disabled") === "true"');
    expect(await focused()).toBe('save');
    // Chrome still names a focused button that was disabled; its focus is gone all the same.
    expect(await evaluate('document.getElementById("save").disabled')).toBe(false);
    await key('Enter');
    await key('Escape');
    await key('Escape');
    // Checked before the next Enter: on the opener it would open a new dialog.
    expect(await evaluate(DIALOG)).toBe(true);
    await evaluate('document.getElementById("name").focus()');
    await key('Enter');
    expect(await evaluate('submits')).toBe(1);
    expect(await evaluate(DIALOG)).toBe(true);
  }, 30_000);

  it('an error is tied to its field, which a failed submit can jump to', async () => {
    await evaluate('focusFirstInvalid(document.getElementById("f"))');
    expect(await focused()).toBe('bad');
    expect(await evaluate('document.getElementById(document.activeElement.getAttribute("aria-describedby")).textContent')).toBe('Fix it');
  }, 30_000);

  it('markup in a message stays text', async () => {
    const markup = '<img src=x onerror="window.ran = 1"><b>x</b>';
    await evaluate(`toast(${JSON.stringify(markup)}, 'error'); void confirmBox(${JSON.stringify(markup)}, { title: '<i>t</i>', confirmText: '<i>c</i>' })`);
    await sleep(150);
    expect(await evaluate('window.ran === undefined && !document.querySelector("#toast-container b, #toast-container img, [role=alertdialog] b, [role=alertdialog] i, [role=alertdialog] img")')).toBe(true);
    expect(await evaluate('document.querySelector("[role=alertdialog] [id$=-message]").textContent')).toBe(markup);
  }, 30_000);

  describe('confirm()', () => {
    it('keeps the focus: Tab never reaches the page, and only the focused button is pressed', async () => {
      await evaluate('window.answer = "none"; void confirmBox("sure?").then((a) => { window.answer = a; })');
      await until(CONFIRM);
      for (let i = 0; i < 5; i++) {
        await key('Tab');
        expect(await evaluate('document.activeElement === document.body || document.querySelector("[role=alertdialog]").contains(document.activeElement)')).toBe(true);
      }
      await evaluate('document.getElementById("opener").focus(); document.activeElement.blur()');
      await key('Enter');
      await sleep(200);
      expect(await evaluate('answer')).toBe('none');
    }, 30_000);

    it('is not answered by the held Enter that opened it', async () => {
      await type('abc');
      await evaluate('document.getElementById("cancel").focus()');
      await key('Enter', 0, 8);
      await sleep(200);
      expect(await evaluate(`${CONFIRM} && ${DIALOG}`)).toBe(true);
    }, 30_000);

    it('keeps its keys from the page until it is gone', async () => {
      await type('abc');
      await key('Escape');
      await until(CONFIRM);
      for (let i = 0; i < 4; i++) {
        for (const kind of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      }
      expect(await evaluate('olderClosed')).toBe(0);
    }, 30_000);

    it('gives the focus back, so typing goes on after "keep editing"', async () => {
      await type('abc');
      await key('Escape');
      await until(CONFIRM);
      await key('Escape');
      await until(`!(${CONFIRM})`);
      expect(await focused()).toBe('name');
      await type('d');
      expect(await evaluate('document.getElementById("name").value')).toBe('abcd');
    }, 30_000);

    it('a click on the backdrop cancels, and its message is announced', async () => {
      await evaluate('window.answer = "none"; void confirmBox("sure?").then((a) => { window.answer = a; })');
      await until(CONFIRM);
      expect(await evaluate('document.getElementById(document.querySelector("[role=alertdialog]").getAttribute("aria-describedby")).textContent')).toBe('sure?');
      for (const kind of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: kind, x: 5, y: 5, button: 'left', clickCount: 1 });
      await until('answer === false');
    }, 30_000);
  });

  describe('closing a dialog that is not free to close', () => {
    for (const [name, screen] of [['phone', { width: 390, touch: true }], ['phone on its side', { width: 844, touch: true }]] as const) {
      it(`Back any number of times stays on the page, ${name}`, async () => {
        await open('', screen);
        await type('abc');
        await back();
        await until(CONFIRM);
        for (let i = 0; i < 2; i++) {
          await back();
          expect(await evaluate(`location.pathname + ${DIALOG}`)).toBe('/true');
        }
        await key('Escape');
        await until(`!(${CONFIRM})`);
        await evaluate('setPending(true)');
        await back();
        await back();
        expect(await evaluate(`location.pathname + ${DIALOG}`)).toBe('/true');
        await evaluate('setPending(false)');
        await back();
        await until(CONFIRM);
        await key('Enter');
        await until(`!(${DIALOG})`);
        await sleep(200);
        expect(await evaluate('location.pathname')).toBe('/');
        await back(); // the dialog left no entry of its own behind
        expect(await evaluate('location.pathname')).toBe('/start');
      }, 30_000);
    }

    it('a submit that starts while the question is open wins over "discard"', async () => {
      await type('abc');
      await key('Escape');
      await until(CONFIRM);
      await evaluate('setPending(true)');
      await key('Enter');
      await until(`!(${CONFIRM})`);
      expect(await evaluate(DIALOG)).toBe(true);
    }, 30_000);

    it('a check that fails keeps the dialog, and the next Back is still guarded', async () => {
      await open('', { width: 390, touch: true });
      await evaluate('window.canClose = () => Promise.reject(new Error("no"))');
      await back();
      await back();
      expect(await evaluate(`location.pathname + ${DIALOG}`)).toBe('/true');
    }, 30_000);

    it('an edge swipe while the check runs does not leave the dialog off screen', async () => {
      await open('', { width: 390, touch: true });
      await evaluate('window.canClose = () => new Promise((resolve) => { window.answerCheck = resolve; })');
      const swipe = async () => {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 5, y: 20 }] });
        for (const x of [60, 160, 300]) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 20 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(500);
      };
      await swipe();
      await until('!!window.answerCheck');
      await swipe();
      await evaluate('answerCheck(false)');
      await sleep(300);
      expect(await evaluate('document.querySelector("[role=dialog]").parentElement.getBoundingClientRect().left')).toBe(0);
    }, 30_000);
  });

  it.each(['hidden', 'autofocus'])('focus enters and returns with a %s control in the body', async (variant) => {
    await open(variant);
    expect(await focused()).toBe('name');
    await key('Escape');
    await until(`!(${DIALOG})`);
    expect(await focused()).toBe('opener');
  }, 30_000);
});
