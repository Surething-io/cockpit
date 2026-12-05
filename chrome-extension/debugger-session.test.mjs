// Contract of debugger-session.js: a session never detaches while one of its
// CDP commands is in flight, and does detach IDLE (5s) after the last one
// settles. Checked over overlapping command timelines with a fake
// chrome.debugger and fake timers.
//
// Why: the idle timer was only re-armed when a command finished, so a long
// command (evaluate awaiting a slow Promise) started within 5s of an earlier
// one was cut off by the earlier one's timer — the detach rejected it mid-wait.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const IDLE = 5_000;
const detaches = [];
const inFlight = new Map(); // tabId → number of fake commands not yet answered

function fakeChrome() {
  const noop = { addListener() {} };
  return {
    debugger: {
      attach: async () => {},
      detach: async ({ tabId }) => { detaches.push({ tabId, at: Date.now(), inFlight: inFlight.get(tabId) || 0 }); },
      // A command named `wait:<ms>` answers after <ms>; anything else at once.
      sendCommand: ({ tabId }, method) => {
        const ms = method.startsWith('wait:') ? Number(method.slice(5)) : 0;
        if (!ms) return Promise.resolve({});
        inFlight.set(tabId, (inFlight.get(tabId) || 0) + 1);
        return new Promise(res => setTimeout(() => {
          inFlight.set(tabId, inFlight.get(tabId) - 1);
          res({});
        }, ms));
      },
      onDetach: noop,
      onEvent: noop,
    },
  };
}

let mod;
beforeAll(async () => {
  globalThis.chrome = fakeChrome();
  mod = await import('./debugger-session.js');
});
beforeEach(() => { vi.useFakeTimers(); detaches.length = 0; inFlight.clear(); });
afterEach(() => { vi.useRealTimers(); });

// Timelines: [start offset ms, command duration ms] per command, on one tab.
const TIMELINES = {
  'one long command': [[0, 12_000]],
  'short, then long within the idle window': [[0, 0], [1_000, 12_000]],
  'long, then short that ends first': [[0, 12_000], [2_000, 0]],
  'two overlapping long commands': [[0, 7_000], [3_000, 9_000]],
  'burst of short commands': [[0, 0], [100, 0], [200, 50], [4_000, 0]],
  'commands just past the idle window': [[0, 0], [IDLE + 500, 8_000]],
};

describe('a debugger session stays attached exactly as long as it is used', () => {
  for (const [name, timeline] of Object.entries(TIMELINES)) {
    it(name, async () => {
      const tabId = Object.keys(TIMELINES).indexOf(name) + 1;
      const t0 = Date.now();
      const results = [];
      for (const [start, ms] of timeline) {
        setTimeout(() => {
          results.push(mod.cdp(tabId, ms ? `wait:${ms}` : 'Runtime.evaluate', {})
            .then(() => 'ok', (e) => `rejected: ${e.message}`));
        }, start);
      }
      const lastEnd = Math.max(...timeline.map(([s, ms]) => s + ms));
      await vi.advanceTimersByTimeAsync(lastEnd + IDLE + 1_000);

      // Never detached while a command was in flight …
      expect(detaches.filter(d => d.inFlight > 0)).toEqual([]);
      // … every command settled normally …
      expect(await Promise.all(results)).toEqual(timeline.map(() => 'ok'));
      // … and it did let go, IDLE after the last command settled.
      const mine = detaches.filter(d => d.tabId === tabId);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine[mine.length - 1].at - t0).toBe(lastEnd + IDLE);
    });
  }
});
