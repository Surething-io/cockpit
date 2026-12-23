#!/usr/bin/env node
/**
 * Measure how opening a session feels on a phone: the /m route in headless
 * Chrome with a throttled CPU and a mobile network, timed segment by segment.
 *
 * Why this exists: every cost it shows is invisible on the desktop. Local
 * requests take <10ms, so an N+1 request pattern, an unbounded history read or
 * a tap lost before hydration never shows up while developing — /m reaches the
 * server over a phone link, where each of those is hundreds of milliseconds.
 *
 * Measure a PRODUCTION build: the dev server compiles on demand and can reload
 * the page mid-measurement. To run one beside a live instance without touching
 * it, isolate the data dir and copy only what the session list reads (never
 * bots, scheduled tasks, push subscriptions or remote access — a copied
 * instance would act on them):
 *
 *   npm run build
 *   H=$(mktemp -d); cp ~/.cockpit/{state.json,projects.json} "$H"/; cp -R ~/.cockpit/projects "$H"/
 *   COCKPIT_HOME="$H" PORT=3460 node server.mjs &
 *   node scripts/perf/mobile-open.mjs --url http://localhost:3460
 *
 * Options: --url (default http://localhost:3457)  --cpu <slowdown, 4>
 *          --latency <ms, 150>  --down <Mbps, 9>  --up <Mbps, 3>
 *          --sessions <first visits to time, 3>  --idle <ms to wait after hydration, 0>
 *          --early   tap the first row the moment it is VISIBLE (before hydration)
 *                    and time until its conversation shows — a tap in that window
 *                    must open the session, not be lost
 *          --chrome <path>   (or CHROME_PATH)
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith('--')) pairs.push([arg.slice(2), all[i + 1]]);
  return pairs;
}, []));
const opt = {
  url: (args.url ?? 'http://localhost:3457').replace(/\/$/, ''),
  cpu: Number(args.cpu ?? 4),
  latency: Number(args.latency ?? 150),
  down: Number(args.down ?? 9),
  up: Number(args.up ?? 3),
  sessions: Number(args.sessions ?? 3),
  idle: Number(args.idle ?? 0),
  early: process.argv.includes('--early'),
  chrome: args.chrome ?? process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
};
if (!existsSync(opt.chrome)) {
  console.error(`Chrome not found at ${opt.chrome} — pass --chrome or set CHROME_PATH.`);
  process.exit(1);
}

// Rows and the history placeholder carry data attributes for this script; the
// class-based selectors are a fallback for builds that predate them.
const ROW = `[data-session-row], button.border-b.px-4.py-3\\\\.5`;
const LOADING = `[data-history-loading]`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = mkdtempSync(join(tmpdir(), 'cockpit-perf-'));
const chrome = spawn(opt.chrome, ['--headless=new', '--password-store=basic', '--use-mock-keychain', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
// Synchronous: timers never fire inside an 'exit' handler.
const cleanup = () => {
  try { chrome.kill('SIGKILL'); } catch { /* already gone */ }
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ }
};
process.on('exit', cleanup);

let port;
for (let i = 0; i < 100 && !port; i++) {
  await sleep(100);
  const file = join(profile, 'DevToolsActivePort');
  if (existsSync(file)) port = readFileSync(file, 'utf8').split('\n')[0];
}
if (!port) { console.error('Chrome did not expose a debugging port'); process.exit(1); }
const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => { ws.onopen = resolve; });
let nextId = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return reply.result?.result?.value;
};

await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true });
await send('Emulation.setCPUThrottlingRate', { rate: opt.cpu });
await send('Network.emulateNetworkConditions', { offline: false, latency: opt.latency, downloadThroughput: (opt.down * 1e6) / 8, uploadThroughput: (opt.up * 1e6) / 8 });

const tapEarly = async () => {
  const t0 = Date.now();
  await send('Page.navigate', { url: `${opt.url}/m` });
  for (let i = 0; i < 1200; i++) { await sleep(10); if (await evaluate(`!!document.querySelector('${ROW}')`).catch(() => false)) break; }
  const visible = Date.now() - t0;
  const wasHydrated = await evaluate(hydrated).catch(() => 0) === 2;
  await evaluate(`document.querySelector('${ROW}').click()`).catch(() => {});
  // Open = a message of the conversation is on the page (header alone does not count).
  for (let i = 0; i < 3000; i++) {
    await sleep(20);
    const open = await evaluate(`!!document.querySelector('[data-role="assistant"], [data-role="user"]')`).catch(() => false);
    if (open) return { visible, wasHydrated, opened: Date.now() - t0 };
  }
  return { visible, wasHydrated, opened: null };
};
const hydrated = `(() => { const row = document.querySelector('${ROW}'); return row ? (Object.keys(row).some((k) => k.startsWith('__reactProps')) ? 2 : 1) : 0; })()`;
if (opt.early) {
  const r = await tapEarly();
  console.log(`/m on ${opt.url} — CPU x${opt.cpu}, ${opt.latency}ms RTT, early tap`);
  console.log(`  row visible ${r.visible}ms, tapped ${r.wasHydrated ? 'AFTER' : 'BEFORE'} hydration → conversation shown ${r.opened === null ? 'NEVER (tap lost)' : `${r.opened}ms`}`);
  process.exit(0);
}
const start = Date.now();
await send('Page.navigate', { url: `${opt.url}/m` });
let visibleAt, hydratedAt;
for (let i = 0; i < 1200 && !hydratedAt; i++) {
  await sleep(25);
  const state = await evaluate(hydrated).catch(() => 0);
  if (state >= 1 && !visibleAt) visibleAt = Date.now() - start;
  if (state === 2) hydratedAt = Date.now() - start;
}
if (!hydratedAt) { console.error('The session list never became interactive'); process.exit(1); }
await evaluate(`performance.setResourceTimingBufferSize(100000)`);

console.log(`/m on ${opt.url} — CPU x${opt.cpu}, ${opt.latency}ms RTT, ${opt.down}/${opt.up} Mbps, cold cache`);
console.log(`  list visible ${visibleAt}ms, tappable ${hydratedAt}ms (dead window ${hydratedAt - visibleAt}ms)`);
if (opt.idle) await sleep(opt.idle);

// Tap one row, then time: placeholder shown → history request → placeholder gone.
const open = (index) => `new Promise((resolve) => {
  const row = document.querySelectorAll('${ROW}')[${index}];
  if (!row) return resolve({ error: 'no row ${index}' });
  const label = row.innerText.split('\\n').slice(0, 2).join(' · ').slice(0, 40);
  const t0 = performance.now();
  let shown = null;
  row.click();
  const tick = () => {
    const now = performance.now();
    const loading = !!document.querySelector('${LOADING}') || [...document.querySelectorAll('div.flex-1.items-center.justify-center')].some((d) => d.textContent === '…');
    if (loading && shown === null) shown = now;
    const settled = shown === null ? now - t0 > 1500 : !loading;
    if (settled || now - t0 > 30000) {
      const read = performance.getEntriesByType('resource').find((e) => e.name.includes('/api/session-by-path') && e.startTime >= t0 - 5);
      resolve({ label, cached: shown === null, total: Math.round((shown === null ? t0 : now) - t0),
        ...(read ? { queued: Math.round(read.requestStart - read.startTime), ttfb: Math.round(read.responseStart - read.requestStart),
          download: Math.round(read.responseEnd - read.responseStart), kb: Math.round(read.encodedBodySize / 1024), render: Math.round(now - read.responseEnd) } : {}) });
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})`;
const backToList = async () => {
  await evaluate(`history.back()`);
  for (let i = 0; i < 80; i++) { await sleep(50); if (await evaluate(hydrated).catch(() => 0) === 2) break; }
  await sleep(400); // let the page slide settle
};

const fmt = (r) => r.error ? r.error
  : r.cached ? `${r.label.padEnd(40)} painted from cache (no placeholder)`
  : `${r.label.padEnd(40)} total ${String(r.total).padStart(5)}ms | queued ${r.queued ?? '-'} ttfb ${r.ttfb ?? '-'} download ${r.download ?? '-'} (${r.kb ?? '-'}KB) render ${r.render ?? '-'}`;
for (let i = 0; i < opt.sessions; i++) {
  console.log(`  first visit #${i}  ${fmt(await evaluate(open(i)))}`);
  await backToList();
}
console.log(`  revisit     #0  ${fmt(await evaluate(open(0)))}`);
// Whole-page request mix: per-row fetches (an N+1) show up here.
const mix = await evaluate(`(() => { const n = {}; for (const e of performance.getEntriesByType('resource')) { const m = /\\/api\\/[\\w/-]+/.exec(e.name); if (m) n[m[0]] = (n[m[0]] || 0) + 1; } return n; })()`);
console.log(`  API requests over the whole run: ${Object.entries(mix).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join('  ')}`);
ws.close();
process.exit(0);
