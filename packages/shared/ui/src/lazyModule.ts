'use client';

import { useEffect, useSyncExternalStore } from 'react';

/**
 * A module loaded on first need instead of at page load.
 *
 * MarkdownRenderer ships in the first-paint bundle of every chat surface,
 * including the phone UI (/m). Two of its dependencies are large and only
 * matter for some messages: the all-languages Prism highlighter (~1MB of
 * grammar source) and KaTeX. Holding them behind `import()` keeps them out of
 * the initial bundle; once loaded they stay in this module-level slot, so every
 * later render (and every other renderer on the page) gets them synchronously.
 */
export interface LazyModule<T> {
  /** The loaded value, or undefined while it has not arrived yet. */
  get: () => T | undefined;
  /** Start loading (idempotent). A failed load can be retried. */
  load: () => Promise<T>;
  subscribe: (listener: () => void) => () => void;
}

export function createLazyModule<T>(loader: () => Promise<T>): LazyModule<T> {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    load: () => {
      pending ??= loader().then(
        (v) => {
          value = v;
          listeners.forEach((l) => l());
          return v;
        },
        (err: unknown) => {
          pending = undefined;
          throw err;
        },
      );
      return pending;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const noValue = () => undefined;

/**
 * Read a lazy module, starting its load when `wanted` and it is not there yet.
 * Re-renders the caller once it arrives. Always undefined during SSR and
 * hydration, so server and client markup agree.
 */
export function useLazyModule<T>(mod: LazyModule<T>, wanted: boolean): T | undefined {
  const value = useSyncExternalStore(mod.subscribe, mod.get, noValue);
  useEffect(() => {
    // A failed chunk load (e.g. a stale tab after an upgrade) leaves the
    // fallback rendering in place; useServerBuildGuard offers the reload.
    if (wanted && value === undefined) mod.load().catch(() => {});
  }, [mod, wanted, value]);
  return value;
}
