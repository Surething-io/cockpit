/**
 * Main-thread time slicing for code-map work.
 *
 * Index builds and analyses run on the same event loop that serves every HTTP
 * request and WebSocket frame, so a long synchronous stretch stalls the whole
 * app, not just the code-map query. The contract: every unit of CPU work (one
 * file stage, one per-file loop body, one clone unit) runs through
 * `inSlice(work)`. Once the main thread has run `SLICE_MS` since the last
 * yield, it yields a real macrotask first, so the longest stall is bounded by
 * the slice plus one unit.
 *
 * Two shapes look equivalent and are not:
 *  - `await check(); work()` — the check and the work are a microtask apart.
 *    Concurrent callers all pass their checks in one turn, then run their work
 *    back to back: 50 parses per "slice" in the original parse loop.
 *  - one setImmediate per waiter — they all run in the same check phase, with
 *    no poll phase (no I/O, no HTTP) in between.
 * So the check and the work run in one synchronous step, and every waiter
 * shares one macrotask and re-checks after it.
 *
 * The clock is module-wide on purpose: concurrent builds and analyses share
 * one main thread, so they share one budget.
 */
import { setImmediate as nextMacrotask } from 'node:timers/promises';
import { Effect } from 'effect';

export const SLICE_MS = 8;

let sliceStarted = performance.now();
let pending: Promise<void> | undefined;

function macrotask(): Promise<void> {
  pending ??= Effect.runPromise(Effect.promise(() => nextMacrotask())).then(() => {
    sliceStarted = performance.now();
    pending = undefined;
  });
  return pending;
}

export async function inSlice<T>(work: () => T): Promise<T> {
  while (pending || performance.now() - sliceStarted >= SLICE_MS) await macrotask();
  return work();
}

const SORT_RUN = 2048;

/** Stable sort whose every step is a bounded `inSlice` unit: sort runs of
 *  SORT_RUN, then merge them pairwise. One `Array.prototype.sort` over a large
 *  array cannot yield. */
export async function sortInSlices<T>(items: readonly T[], compare: (a: T, b: T) => number): Promise<T[]> {
  let runs: T[][] = [];
  for (let i = 0; i < items.length; i += SORT_RUN) {
    runs.push(await inSlice(() => items.slice(i, i + SORT_RUN).sort(compare)));
  }
  while (runs.length > 1) {
    const merged: T[][] = [];
    for (let i = 0; i < runs.length; i += 2) {
      const [a, b] = [runs[i], runs[i + 1]];
      merged.push(b ? await inSlice(() => merge(a, b, compare)) : a);
    }
    runs = merged;
  }
  return runs[0] ?? [];
}

function merge<T>(a: T[], b: T[], compare: (a: T, b: T) => number): T[] {
  const out: T[] = new Array(a.length + b.length);
  let i = 0, j = 0, k = 0;
  // `<= 0` takes from the left run on ties: stability.
  while (i < a.length && j < b.length) out[k++] = compare(a[i], b[j]) <= 0 ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}
