/**
 * Coalesce per-row lookups into one request per group.
 *
 * Why: list rows used to fetch their own data — every session row its title,
 * every message bubble its snapshot status. Locally that is invisible (<10ms
 * per request); on a phone it is dozens of requests filling the browser's six
 * connections, so the read the user is actually waiting for (the history page)
 * queues behind them — measured at ~0.5s on a 150ms-RTT link.
 *
 * The contract: a row component asks for ITS key through a loader made here;
 * lookups issued together are grouped (`group`, e.g. by cwd), de-duplicated
 * (`id`) and answered from one `load` call per group. A key the batch did not
 * return answers `undefined`; a failed batch fails each caller.
 *
 * It behaves like the per-row request it replaces in two more ways callers rely
 * on (useChatVisibility's browser suite pins both):
 *  - Timing: the request goes out within the same task. Lookups are collected
 *    until a microtask passes with no new one — Effect starts forked fibers on
 *    successive microtasks, so a fixed single tick would split one commit's
 *    rows — never deferred to a timer.
 *  - Cancellation: an interrupted caller stops waiting, and once a batch in
 *    flight has no caller left its request is interrupted (the fetch's
 *    AbortSignal fires), exactly as cancelling the lone request did.
 */
import { Effect, Exit, Fiber } from 'effect';
import type { AppError } from '@cockpit/effect-core';

export interface BatchSpec<K, V> {
  /** Keys in one group are fetched by the same `load` call. */
  group: (key: K) => string;
  /** Identity within a group: repeated keys are asked for once. */
  id: (key: K) => string;
  /** Fetch a group's keys; return the values by `id`. Must honour interruption. */
  load: (keys: K[]) => Effect.Effect<ReadonlyMap<string, V>, AppError>;
  /** Split a larger group into several requests (URL length, server fan-out). */
  maxBatch?: number;
}

type Resume<V> = (exit: Exit.Exit<V | undefined, AppError>) => void;
interface Entry<K, V> { key: K; waiters: Set<Resume<V>>; batch?: Batch<K, V> }
interface Batch<K, V> { entries: Entry<K, V>[]; fiber?: Fiber.RuntimeFiber<ReadonlyMap<string, V>, AppError>; done: boolean }

export function createBatchLoader<K, V>(spec: BatchSpec<K, V>): (key: K) => Effect.Effect<V | undefined, AppError> {
  const max = spec.maxBatch ?? 100;
  let queued = new Map<string, Map<string, Entry<K, V>>>();
  let generation = 0;
  let scheduled = false;

  const send = (entries: Entry<K, V>[]) => {
    const batch: Batch<K, V> = { entries, done: false };
    for (const entry of entries) entry.batch = batch;
    const fiber = Effect.runFork(spec.load(entries.map((entry) => entry.key)));
    batch.fiber = fiber;
    fiber.addObserver((exit) => {
      batch.done = true;
      if (Exit.isInterrupted(exit)) return; // every caller already left
      for (const entry of entries) {
        const answer: Exit.Exit<V | undefined, AppError> = Exit.isSuccess(exit)
          ? Exit.succeed(exit.value.get(spec.id(entry.key)))
          : Exit.failCause(exit.cause);
        for (const resume of [...entry.waiters]) resume(answer);
      }
    });
  };

  const flush = () => {
    scheduled = false;
    const groups = queued;
    queued = new Map();
    for (const entries of groups.values()) {
      const live = [...entries.values()].filter((entry) => entry.waiters.size > 0);
      for (let i = 0; i < live.length; i += max) send(live.slice(i, i + max));
    }
  };

  // Flush once a microtask passes with no new lookup (see the header).
  const schedule = () => {
    const seen = ++generation;
    if (scheduled) return;
    scheduled = true;
    const settle = (last: number) => queueMicrotask(() => {
      if (generation !== last) settle(generation);
      else flush();
    });
    settle(seen);
  };

  return (key) => Effect.async<V | undefined, AppError>((resume) => {
    const group = spec.group(key);
    const id = spec.id(key);
    const entries = queued.get(group) ?? new Map<string, Entry<K, V>>();
    queued.set(group, entries);
    const entry = entries.get(id) ?? { key, waiters: new Set<Resume<V>>() };
    entries.set(id, entry);
    const waiter: Resume<V> = (exit) => resume(exit);
    entry.waiters.add(waiter);
    schedule();
    return Effect.sync(() => {
      entry.waiters.delete(waiter);
      const batch = entry.batch;
      if (batch && !batch.done && batch.fiber && batch.entries.every((e) => e.waiters.size === 0)) {
        Effect.runFork(Fiber.interrupt(batch.fiber));
      }
    });
  });
}
