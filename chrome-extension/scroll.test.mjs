// `browser <id> scroll` in a background tab, where Chrome does not run the
// wheel and page-core scrolls the DOM itself. It must move what a wheel at the
// same point would move.
//
// Why: it scrolled `window` only. On an app-shell page — Grafana, most
// dashboards: body locked at the viewport, the content in an inner scroll
// container — the window cannot move, so `scroll down` reported success and
// nothing happened; the panels below the fold stayed out of reach.
//
// Real layout decides every case here, so this runs page-core.js in headless
// Chrome over CDP (the way scripts/perf/mobile-open.mjs does). Without a Chrome
// on this machine (CHROME_PATH, or the default install path) it is skipped.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME_PATH
  ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
    .find((p) => existsSync(p));
const CORE = readFileSync(new URL('./page-core.js', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chrome, profile, ws;
const pending = new Map();
let nextId = 0;
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return reply.result?.result?.value;
}

/** Load `body` as a page with page-core in it. */
async function page(head, body) {
  const html = `<!doctype html><html><head><style>${head}</style></head><body>${body}</body></html>`;
  await send('Page.navigate', { url: `data:text/html;base64,${Buffer.from(html).toString('base64')}` });
  for (let i = 0; i < 100; i++) { await sleep(20); if (await evaluate('document.readyState') === 'complete') break; }
  await evaluate(CORE);
}
const run = (action, params) =>
  evaluate(`globalThis.__cockpitCore.run(${JSON.stringify(action)}, ${JSON.stringify(params)})`);
const tall = (n = 40) => Array.from({ length: n }, (_, i) => `<p>row ${i}</p>`).join('');

describe.skipIf(!CHROME)('page-core scroll moves what the wheel would', () => {
  beforeAll(async () => {
    profile = mkdtempSync(join(tmpdir(), 'cockpit-scroll-'));
    chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, '--window-size=800,600', 'about:blank'], {
      stdio: 'ignore',
      // Own process group (POSIX), so teardown can stop Chrome's helpers too.
      detached: process.platform !== 'win32',
    });
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(100);
      const f = join(profile, 'DevToolsActivePort');
      if (existsSync(f)) port = readFileSync(f, 'utf8').split('\n')[0];
    }
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    };
  }, 30_000);
  afterAll(async () => {
    try { ws?.close(); } catch { /* gone */ }
    // Chrome and its helpers write the profile until they exit, and a file created
    // while it is being removed fails the removal (ENOTEMPTY): stop the whole group
    // and wait for it first, as evaluate.test.mjs does.
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise((r) => chrome.once('exit', r));
      try {
        if (process.platform === 'win32') chrome.kill();
        else process.kill(-chrome.pid, 'SIGTERM');
      } catch { /* already gone */ }
      await Promise.race([exited, sleep(5000)]);
    }
    if (chrome && process.platform !== 'win32') {
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* group already gone */ }
    }
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('an app shell: the inner container under the centre moves, not the locked page', async () => {
    await page('html,body{margin:0;height:100%;overflow:hidden} header{height:60px} #main{position:absolute;top:60px;bottom:0;left:0;right:0;overflow:auto}',
      `<header>bar</header><div id="main" aria-label="Dashboard content">${tall()}</div>`);
    const r = await run('scroll', { direction: 'down', amount: 400 });
    expect(await evaluate('document.getElementById("main").scrollTop')).toBe(400);
    expect(await evaluate('document.scrollingElement.scrollTop')).toBe(0);
    expect(r).toMatchObject({ moved: 400, container: 'div (Dashboard content)' });
  }, 30_000);

  it('a plain document: the page moves', async () => {
    await page('body{margin:0}', tall());
    const r = await run('scroll', { direction: 'down', amount: 250 });
    expect(await evaluate('document.scrollingElement.scrollTop')).toBe(250);
    expect(r).toMatchObject({ moved: 250, container: 'page' });
  }, 30_000);

  it('an inner box already at its end hands the scroll to the page around it', async () => {
    // 600px viewport: the centre (y=300) is inside #inner (100..500).
    await page('body{margin:0} #inner{height:400px;overflow:auto;margin-top:100px}',
      `<div id="inner">${tall(30)}</div>${tall()}`);
    await evaluate('const i = document.getElementById("inner"); i.scrollTop = i.scrollHeight');
    const r = await run('scroll', { direction: 'down', amount: 100 });
    expect(await evaluate('document.scrollingElement.scrollTop')).toBe(100);
    expect(r).toMatchObject({ moved: 100, container: 'page' });
  }, 30_000);

  it('with a ref, the box around that element moves', async () => {
    await page('html,body{margin:0;height:100%;overflow:hidden} #left,#right{position:absolute;top:0;bottom:0;width:50%;overflow:auto} #right{left:50%}',
      `<div id="left">${tall()}</div><div id="right" aria-label="Side">${tall()}<button>deep</button></div>`);
    const tree = await run('snapshot', {});
    const ref = /button "deep" \[([^\]]+)\]/.exec(typeof tree === 'string' ? tree : JSON.stringify(tree))?.[1];
    expect(ref).toBeTruthy();
    const r = await run('scroll', { direction: 'down', amount: 150, ref });
    expect(await evaluate('document.getElementById("right").scrollTop')).toBe(150);
    expect(await evaluate('document.getElementById("left").scrollTop')).toBe(0);
    expect(r).toMatchObject({ moved: 150, container: 'div (Side)' });
  }, 30_000);

  // The foreground path sends a real wheel and measures with _scrollWatch: the
  // box it watches must be the one Chrome actually moves, or `moved` reads 0
  // while the page scrolled (what cpbj, a Grafana tab, reported before).
  it('a real wheel moves the box _scrollWatch watched', async () => {
    await page('html,body{margin:0;height:100%;overflow:hidden} header{height:60px} #main{position:absolute;top:60px;bottom:0;left:0;right:0;overflow:auto}',
      `<header>bar</header><div id="main" aria-label="Dashboard content">${tall()}</div>`);
    const watch = await run('_scrollWatch', { direction: 'down', x: 400, y: 300 });
    expect(watch).toMatchObject({ container: 'div (Dashboard content)', top: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY: 300 });
    let now = 0;
    for (let i = 0; i < 30 && now < 300; i++) { await sleep(50); now = (await run('_scrollWatch', { read: true })).top; }
    expect(now).toBe(300);
    expect(await evaluate('document.getElementById("main").scrollTop')).toBe(300);
  }, 30_000);

  it('nothing that can move says so instead of claiming it scrolled', async () => {
    await page('html,body{margin:0;height:100%;overflow:hidden}', '<p>short</p>');
    const r = await run('scroll', { direction: 'down', amount: 300 });
    expect(r.moved).toBe(0);
    expect(r.note).toMatch(/Nothing moved/);
  }, 30_000);
});
