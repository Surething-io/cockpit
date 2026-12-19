/**
 * watchHost — the only place in the server that touches `fs.watch`.
 *
 * Every watcher lives in one worker thread; the main thread holds lightweight
 * handles and receives events by message. Pinned by
 * constraints/fs-watch-only-in-watch-host.test.ts.
 *
 * Why a worker: on macOS a directory watch is an FSEvents stream, and creating
 * or closing one is a synchronous native call with a heavy-tailed latency —
 * usually <1 ms, sometimes over a second. A page reload closes well over a
 * hundred watchers (one per sidebar project, per .git/refs, per global-state
 * socket); one slow close used to stall every request and socket on the server,
 * keeping the workspace on its "Loading…" screen. In the worker the same close
 * blocks only the worker's own event loop.
 *
 * Differences from fs.watch callers must know about:
 * - Start-up is asynchronous: a missing path is reported through the handle's
 *   'error' listeners (err.code === 'ENOENT'), never thrown.
 * - Events are batched per ~10 ms tick and de-duplicated within a batch
 *   (same eventType + filename) — every caller here debounces anyway.
 * - If the worker dies it is respawned and every live handle is re-registered.
 * - Handles on the same (path, recursive) share one native watcher, and a
 *   native watcher outlives its last handle by LINGER_MS. A reload releases
 *   and re-subscribes the same few hundred paths within a second; without the
 *   linger every reload queued that many slow closes in the worker, and new
 *   subscriptions waited behind them (16–40 s measured). Pass `shared: false`
 *   for a private watcher that closes at once — e.g. a per-file watch that is
 *   re-created to bind a new inode, which a lingering one would defeat.
 *
 * The worker body is an inline CommonJS string (`eval: true`) so it runs the
 * same under tsx (dev), the tsup bundle (prod) and vitest, with no extra build
 * entry or file path to resolve. It depends only on Node built-ins.
 */
import { Worker } from 'worker_threads';

export type WatchListener = (eventType: string, filename: string | null) => void;

export interface WatchError extends Error {
  code?: string;
}

export interface HostWatchOptions {
  recursive?: boolean;
  /** Default true: share the native watcher and let it linger after close. */
  shared?: boolean;
}

export interface HostWatcher {
  /** Stop watching. Idempotent; returns immediately (the native close runs in the worker). */
  close(): void;
  on(event: 'error', listener: (err: WatchError) => void): HostWatcher;
}

type ToWorker =
  | { op: 'watch'; id: number; path: string; recursive: boolean }
  | { op: 'unwatch'; id: number };

type FromWorker =
  | { kind: 'events'; items: Array<[id: number, eventType: string, filename: string | null]> }
  | { kind: 'error'; id: number; code?: string; message: string };

const WORKER_SOURCE = String.raw`
const { parentPort } = require('node:worker_threads');
const { watch } = require('node:fs');
const watchers = new Map();
let batch = new Map();
let timer = null;
function flush() {
  timer = null;
  const items = [...batch.values()];
  batch = new Map();
  if (items.length) parentPort.postMessage({ kind: 'events', items });
}
function fail(id, err) {
  parentPort.postMessage({ kind: 'error', id, code: err && err.code, message: String((err && err.message) || err) });
}
parentPort.on('message', (m) => {
  if (m.op === 'watch') {
    try {
      const w = watch(m.path, { recursive: m.recursive }, (eventType, filename) => {
        const name = filename == null ? null : String(filename);
        batch.set(m.id + '\0' + eventType + '\0' + name, [m.id, eventType, name]);
        if (!timer) timer = setTimeout(flush, 10);
      });
      w.on('error', (err) => {
        watchers.delete(m.id);
        try { w.close(); } catch {}
        fail(m.id, err);
      });
      watchers.set(m.id, w);
    } catch (err) {
      fail(m.id, err);
    }
  } else if (m.op === 'unwatch') {
    const w = watchers.get(m.id);
    if (w) {
      watchers.delete(m.id);
      try { w.close(); } catch {}
    }
  }
});
`;

const RESPAWN_DELAY_MS = 1000;
const LINGER_MS = 30_000;

interface Handle {
  listener: WatchListener;
  errorListeners: Array<(err: WatchError) => void>;
}

/** One watcher in the worker, serving every handle on its (path, recursive). */
interface Native {
  id: number;
  key: string | null; // null = unshared
  path: string;
  recursive: boolean;
  handles: Set<Handle>;
  lingerTimer: ReturnType<typeof setTimeout> | null;
}

class WatchHost {
  private worker: Worker | null = null;
  private respawnTimer: ReturnType<typeof setTimeout> | null = null;
  private nextId = 1;
  private lingerMs = LINGER_MS;
  private readonly natives = new Map<number, Native>();
  private readonly byKey = new Map<string, Native>();
  private readonly posted = { watch: 0, unwatch: 0 };

  watch(path: string, options: HostWatchOptions, listener: WatchListener): HostWatcher {
    const recursive = !!options.recursive;
    const key = options.shared === false ? null : `${recursive ? 'r' : 'f'}\0${path}`;
    let native = key === null ? undefined : this.byKey.get(key);
    if (native) {
      if (native.lingerTimer) {
        clearTimeout(native.lingerTimer);
        native.lingerTimer = null;
      }
    } else {
      native = { id: this.nextId++, key, path, recursive, handles: new Set(), lingerTimer: null };
      this.natives.set(native.id, native);
      if (key !== null) this.byKey.set(key, native);
      this.post({ op: 'watch', id: native.id, path, recursive });
    }
    const handle: Handle = { listener, errorListeners: [] };
    native.handles.add(handle);
    const owner = native;
    const api: HostWatcher = {
      close: () => {
        if (!owner.handles.delete(handle)) return;
        if (owner.handles.size === 0) this.release(owner);
      },
      on: (_event, fn) => {
        handle.errorListeners.push(fn);
        return api;
      },
    };
    return api;
  }

  /** Live handle count — for tests and diagnostics. */
  get size(): number {
    let n = 0;
    for (const native of this.natives.values()) n += native.handles.size;
    return n;
  }

  /** Test hook: watch / unwatch messages sent to the worker so far. */
  postedForTest(): { watch: number; unwatch: number } {
    return { ...this.posted };
  }

  /** Test hook: override the linger period (undefined restores the default). */
  setLingerMsForTest(ms: number | undefined): void {
    this.lingerMs = ms ?? LINGER_MS;
  }

  /** Test hook: kill the worker as if it had crashed. */
  async terminateWorkerForTest(): Promise<void> {
    await this.worker?.terminate();
  }

  private release(native: Native): void {
    if (native.key === null) {
      this.drop(native);
      return;
    }
    native.lingerTimer = setTimeout(() => {
      native.lingerTimer = null;
      if (native.handles.size === 0) this.drop(native);
    }, this.lingerMs);
    native.lingerTimer.unref?.();
  }

  private drop(native: Native): void {
    if (this.natives.get(native.id) !== native) return;
    this.forget(native);
    this.post({ op: 'unwatch', id: native.id });
  }

  private forget(native: Native): void {
    if (native.lingerTimer) clearTimeout(native.lingerTimer);
    native.lingerTimer = null;
    this.natives.delete(native.id);
    if (native.key !== null && this.byKey.get(native.key) === native) this.byKey.delete(native.key);
  }

  private post(msg: ToWorker): void {
    // While a respawn is pending, live natives are replayed on spawn.
    if (this.respawnTimer) return;
    this.posted[msg.op]++;
    this.ensureWorker().postMessage(msg);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_SOURCE, { eval: true });
    worker.unref();
    worker.on('message', (msg: FromWorker) => this.onMessage(msg));
    worker.on('error', (err) => {
      console.error('[watchHost] worker error:', err);
    });
    worker.on('exit', (code) => {
      if (this.worker !== worker) return;
      this.worker = null;
      // Lingering natives have no one to serve; let them go with the worker.
      for (const native of [...this.natives.values()]) {
        if (native.handles.size === 0) this.forget(native);
      }
      if (this.natives.size === 0) return;
      console.error(`[watchHost] worker exited (code ${code}); respawning with ${this.natives.size} watcher(s)`);
      this.respawnTimer = setTimeout(() => {
        this.respawnTimer = null;
        for (const native of this.natives.values()) {
          this.post({ op: 'watch', id: native.id, path: native.path, recursive: native.recursive });
        }
      }, RESPAWN_DELAY_MS);
      this.respawnTimer.unref?.();
    });
    this.worker = worker;
    return worker;
  }

  private onMessage(msg: FromWorker): void {
    if (msg.kind === 'events') {
      for (const [id, eventType, filename] of msg.items) {
        const native = this.natives.get(id);
        if (!native) continue;
        for (const handle of [...native.handles]) {
          try {
            handle.listener(eventType, filename);
          } catch (err) {
            console.error('[watchHost] listener error:', err);
          }
        }
      }
      return;
    }
    const native = this.natives.get(msg.id);
    if (!native) return;
    // The worker has already dropped this watcher; every handle on it is dead.
    this.forget(native);
    const err: WatchError = Object.assign(new Error(msg.message), { code: msg.code });
    for (const handle of native.handles) {
      for (const fn of handle.errorListeners) {
        try {
          fn(err);
        } catch (e) {
          console.error('[watchHost] error listener threw:', e);
        }
      }
    }
  }
}

// One worker per process, surviving dev HMR and the custom-server dual module
// load (same reason fileWatcher pins itself to globalThis).
const g = globalThis as unknown as { __cockpitWatchHost?: WatchHost };
export const watchHost: WatchHost = g.__cockpitWatchHost ?? (g.__cockpitWatchHost = new WatchHost());

/** Drop-in for `fs.watch(path, options, listener)` that never blocks the calling thread. */
export function hostWatch(path: string, options: HostWatchOptions, listener: WatchListener): HostWatcher {
  return watchHost.watch(path, options, listener);
}
