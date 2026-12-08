// Contract of evaluate.js, checked against a real Chromium over CDP: whatever
// the code's value is, and however it is wrapped (plain, Promise, async IIFE,
// top-level await, thenable, delayed, function body with `return`), evaluate
// returns the settled value — on a normal page (MAIN-world path) and on a page
// that blocks eval (CDP fallback path). A rejection or a throw surfaces as an
// error, and the code runs at most once.
//
// Code injected over CDP is exempt from page CSP, so a CSP header cannot
// force the fallback here; the blocked page instead replaces every way of
// compiling a string (eval, Function, AsyncFunction) with one that throws the
// EvalError a CSP block raises, which is what the MAIN-world path detects.
//
// Known gap, by design: a top-level `return` works on the MAIN-world path only.
// replMode rejects it, and nothing can tell "return" from "top-level await"
// without running the code, so the CDP path does not try.
//
// Skipped when no Chromium binary is found (set CHROME_PATH to force one).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import WebSocket from 'ws';
import { mainWorldEval, cdpEvaluateVia } from './evaluate.js';

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [];
  for (const cache of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!existsSync(cache)) continue;
    for (const d of readdirSync(cache).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
      for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64', 'chrome-linux']) {
        candidates.push(join(cache, d, sub, 'chrome-headless-shell'));
      }
    }
  }
  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  );
  return candidates.find(p => existsSync(p)) ?? null;
}

const CHROME = findChrome();

// Every value kind evaluate must carry back, as source and as expected result.
const VALUES = [
  ['7', 7],
  ['"text"', 'text'],
  ['true', true],
  ['null', null],
  ['undefined', undefined],
  ['({a: 1, b: [1, "x"]})', { a: 1, b: [1, 'x'] }],
  ['[1, {p: {q: [2]}}]', [1, { p: { q: [2] } }]],
];

// Every way the value can arrive: settled or not, native or not.
// A third element limits a wrapping to one path (see the header).
const WRAPS = [
  ['plain', v => v],
  ['Promise.resolve', v => `Promise.resolve(${v})`],
  ['async IIFE', v => `(async () => ${v})()`],
  ['top-level await', v => `await Promise.resolve(${v})`],
  ['thenable', v => `({ then(res) { res(${v}); } })`],
  ['delayed', v => `new Promise(r => setTimeout(() => r(${v}), 30))`],
  ['nested Promise', v => `Promise.resolve(Promise.resolve(${v}))`],
  ['trailing semicolon', v => `await Promise.resolve(${v});`],
  ['statements', v => `const x = ${v};\nx`],
  ['function body', v => `const x = await Promise.resolve(${v});\nreturn x;`, 'main'],
];

// Each must surface as an error containing "boom" — never as a value.
const FAILURES = [
  ['Promise.reject', 'Promise.reject(new Error("boom"))'],
  ['async throw', '(async () => { throw new Error("boom"); })()'],
  ['sync throw', '(() => { throw new Error("boom"); })()'],
  ['top-level await rejection', 'await Promise.reject(new Error("boom"))'],
  ['throw in function body', 'await 0;\nthrow new Error("boom");'],
];

const BLOCK_EVAL = `(() => {
  const blocked = function () {
    throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script");
  };
  window.eval = blocked;
  window.Function = blocked;
  Object.defineProperty(Object.getPrototypeOf(async function () {}), 'constructor', { value: blocked });
})()`;

describe.skipIf(!CHROME)('evaluate settles every value on both paths (real Chromium)', () => {
  let proc, profile, ws, nextId = 1;
  const pending = new Map();

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  // What the extension does: MAIN-world eval first (executeScript rebuilds the
  // function from its source, as this does), CDP fallback when CSP blocks eval.
  async function evaluate(code) {
    const r = await send('Runtime.evaluate', {
      expression: `(${mainWorldEval.toString()})(${JSON.stringify(code)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    const main = r.result.value;
    if (main.ok) return { path: 'main', value: main.data };
    if (main.csp) return { path: 'cdp', value: await cdpEvaluateVia(send, code) };
    throw new Error(main.error);
  }

  // A fresh document per test, so page state (a stubbed eval, counters) never leaks.
  async function freshPage(blockEval) {
    const title = `p${nextId}`;
    await send('Page.navigate', { url: `data:text/html,<title>${title}</title>` });
    for (let i = 0; i < 100; i++) {
      const r = await send('Runtime.evaluate', { expression: 'document.readyState + "|" + document.title', returnByValue: true });
      if (r.result.value === `complete|${title}`) break;
      if (i === 99) throw new Error('page did not load');
      await new Promise(res => setTimeout(res, 20));
    }
    if (blockEval) await send('Runtime.evaluate', { expression: BLOCK_EVAL });
  }

  beforeAll(async () => {
    profile = mkdtempSync(join(tmpdir(), 'cockpit-eval-test-'));
    // Own process group (POSIX), so teardown can stop Chrome's helpers too.
    proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const browserWs = await new Promise((resolve, reject) => {
      let buf = '';
      proc.stderr.on('data', d => {
        buf += d;
        const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) resolve(m[1]);
      });
      proc.on('exit', code => reject(new Error(`chrome exited ${code}: ${buf}`)));
    });
    const { port } = new URL(browserWs);
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find(t => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    ws.on('message', raw => {
      const msg = JSON.parse(raw);
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    });
    await send('Page.enable');
    await send('Runtime.enable');
  }, 30_000);

  afterAll(async () => {
    ws?.close();
    // Chrome keeps writing its profile until it has exited, and its helper
    // processes (crashpad, zygote) can outlive the browser process; deleting
    // the directory before they are gone races with them (ENOTEMPTY). Stop
    // the whole process group, not just the browser.
    if (proc && proc.exitCode === null) {
      const exited = new Promise(res => proc.once('exit', res));
      try {
        if (process.platform === 'win32') proc.kill();
        else process.kill(-proc.pid, 'SIGTERM');
      } catch { /* already gone */ }
      await Promise.race([exited, new Promise(res => setTimeout(res, 5000))]);
    }
    if (proc && process.platform !== 'win32') {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* group already gone */ }
    }
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  for (const [pageName, blockEval, expectedPath] of [['open', false, 'main'], ['eval-blocked', true, 'cdp']]) {
    it(`${pageName} page: every value × every wrapping comes back settled (${expectedPath} path)`, async () => {
      await freshPage(blockEval);
      const failures = [];
      for (const [src, expected] of VALUES) {
        for (const [wrapName, wrap, only] of WRAPS) {
          if (only && only !== expectedPath) continue;
          const got = await evaluate(wrap(src)).catch(e => ({ path: '?', error: e.message }));
          if (got.error) { failures.push(`${wrapName} ${src}: threw ${got.error}`); continue; }
          if (got.path !== expectedPath) failures.push(`${wrapName} ${src}: ran on ${got.path}, expected ${expectedPath}`);
          try { expect(got.value).toEqual(expected); } catch { failures.push(`${wrapName} ${src}: got ${JSON.stringify(got.value)}`); }
        }
      }
      expect(failures).toEqual([]);
    }, 30_000);

    it(`${pageName} page: rejections and throws are errors, not values`, async () => {
      await freshPage(blockEval);
      const failures = [];
      for (const [name, code] of FAILURES) {
        const outcome = await evaluate(code).then(v => ({ value: v }), e => ({ error: String(e.message) }));
        if (!/boom/.test(outcome.error ?? '')) failures.push(`${name}: ${outcome.error ?? `resolved to ${JSON.stringify(outcome.value)}`}`);
      }
      expect(failures).toEqual([]);
    }, 30_000);

    it(`${pageName} page: a real syntax error is reported, not swallowed`, async () => {
      await freshPage(blockEval);
      const outcome = await evaluate('let = = 1').then(v => ({ value: v }), e => ({ error: String(e.message) }));
      expect(outcome.error).toMatch(/SyntaxError|Unexpected/);
    }, 30_000);

    it(`${pageName} page: the code runs at most once, whatever the outcome`, async () => {
      await freshPage(blockEval);
      const bump = 'window.__runs = (window.__runs || 0) + 1;';
      const cases = [
        `${bump} 1`,                                               // plain
        `${bump} await 0; 1`,                                      // top-level await, statements
        `${bump} throw new Error("boom")`,                         // throws while running
        `${bump} await Promise.reject(new Error("boom"))`,         // rejects
        // A SyntaxError raised while running is not a parse error: nothing
        // may take it as a cue to re-run the code in another form.
        `${bump} JSON.parse("bad")`,
        `${bump} await 0; JSON.parse("bad")`,
        `${bump} await Promise.reject(new SyntaxError("boom"))`,
        `${bump} (() => { throw new SyntaxError("boom"); })()`,
        ...(expectedPath === 'main' ? [`${bump} return 1`] : []),  // function body (see header)
      ];
      const failures = [];
      for (const code of cases) {
        await send('Runtime.evaluate', { expression: 'window.__runs = 0' });
        await evaluate(code).catch(() => {});
        const runs = (await send('Runtime.evaluate', { expression: 'window.__runs', returnByValue: true })).result.value;
        if (runs !== 1) failures.push(`${JSON.stringify(code)} ran ${runs} times`);
      }
      expect(failures).toEqual([]);
    }, 30_000);
  }

  it('cdp path: concurrent evaluates on one page each settle to their own value', async () => {
    await freshPage(true);
    // One call's cleanup must never release another call's objects. The
    // interleaving is timing-dependent, so run enough batches to hit it.
    const BATCHES = 20, N = 40;
    const failures = [];
    for (let b = 0; b < BATCHES; b++) {
      // Mixed: a primitive result finishes in one step and cleans up at once,
      // while the object results of calls sent with it still need a second step.
      const expected = (i) => (i % 3 === 0 ? i : { i });
      const outcomes = await Promise.all(Array.from({ length: N }, (_, i) =>
        cdpEvaluateVia(send, i % 3 === 0 ? `${i}` : `Promise.resolve({ i: ${i} })`)
          .then(v => v, e => ({ error: e.message }))));
      outcomes.forEach((o, i) => {
        if (JSON.stringify(o) !== JSON.stringify(expected(i))) failures.push(`batch ${b} #${i}: ${JSON.stringify(o)}`);
      });
    }
    expect(failures.slice(0, 5)).toEqual([]);
  }, 30_000);
});
