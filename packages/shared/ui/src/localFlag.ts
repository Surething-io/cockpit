'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { Effect } from 'effect';

/**
 * A browser-local on/off preference — a view habit kept per device, not per
 * project (a folded list, a collapsed column).
 *
 * Every chat and every project iframe stays mounted, so a component that read
 * the flag once at mount went stale as soon as another instance changed it:
 * hide the pinned list in one chat, switch to another, and it was back. Here
 * every reader of a key subscribes to the same value — readers in this
 * document are told directly on write, readers in other documents (project
 * iframes, other tabs; each has its own copy of this module) through the
 * browser's `storage` event, which fires in every OTHER same-origin document.
 *
 * Storage failures (private mode, a disabled store) read as false and drop the
 * write; the flag then lives only until reload.
 */

const readers = new Map<string, Set<() => void>>();

export function readLocalFlag(key: string): boolean {
  return Effect.runSync(Effect.try(() => window.localStorage.getItem(key) === '1').pipe(Effect.orElseSucceed(() => false)));
}

export function writeLocalFlag(key: string, value: boolean): void {
  Effect.runSync(Effect.try(() => window.localStorage.setItem(key, value ? '1' : '0')).pipe(Effect.orElseSucceed(() => undefined)));
  readers.get(key)?.forEach((notify) => notify());
}

export function subscribeLocalFlag(key: string, notify: () => void): () => void {
  const set = readers.get(key) ?? new Set();
  readers.set(key, set);
  set.add(notify);
  const fromOtherDocument = (e: StorageEvent) => { if (e.key === key) notify(); };
  window.addEventListener('storage', fromOtherDocument);
  return () => {
    set.delete(notify);
    window.removeEventListener('storage', fromOtherDocument);
  };
}

/** [value, set]. False on the server and during hydration; the stored value after. */
export function useLocalFlag(key: string): [boolean, (value: boolean) => void] {
  const subscribe = useCallback((notify: () => void) => subscribeLocalFlag(key, notify), [key]);
  const value = useSyncExternalStore(subscribe, () => readLocalFlag(key), () => false);
  const set = useCallback((next: boolean) => writeLocalFlag(key, next), [key]);
  return [value, set];
}

/**
 * The same browser-local preference, for a pick among a few named options
 * (a segmented control) rather than on/off. Same subscription, so every reader
 * of a key — in this document and in other project iframes — stays in step.
 * A missing or unknown stored value reads as `fallback`.
 */
export function readLocalChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  const raw = Effect.runSync(Effect.try(() => window.localStorage.getItem(key)).pipe(Effect.orElseSucceed(() => null)));
  return (choices as readonly string[]).includes(raw ?? '') ? (raw as T) : fallback;
}

export function writeLocalChoice(key: string, value: string): void {
  Effect.runSync(Effect.try(() => window.localStorage.setItem(key, value)).pipe(Effect.orElseSucceed(() => undefined)));
  readers.get(key)?.forEach((notify) => notify());
}

/** [value, set]. `fallback` on the server and during hydration; the stored value after. */
export function useLocalChoice<T extends string>(key: string, choices: readonly T[], fallback: T): [T, (value: T) => void] {
  const subscribe = useCallback((notify: () => void) => subscribeLocalFlag(key, notify), [key]);
  const value = useSyncExternalStore(subscribe, () => readLocalChoice(key, choices, fallback), () => fallback);
  const set = useCallback((next: T) => writeLocalChoice(key, next), [key]);
  return [value, set];
}
