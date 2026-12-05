import { beforeEach, describe, expect, it, vi } from 'vitest';

// A browser-local on/off preference (a view habit: a folded list, a collapsed
// column). Every chat and every project iframe stays mounted, so a flag read
// once at mount went stale the moment another instance changed it — hide the
// pinned list in one chat, switch to another, and it was back. The store makes
// every reader of a key one subscriber of the same value: in this document
// directly, in other documents (project iframes, other tabs) through the
// browser's `storage` event.

type Listener = (e: { key: string | null; newValue: string | null }) => void;
let storage: Map<string, string>;
let storageListeners: Set<Listener>;

beforeEach(() => {
  vi.resetModules();
  storage = new Map();
  storageListeners = new Set();
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
    addEventListener: (type: string, fn: Listener) => { if (type === 'storage') storageListeners.add(fn); },
    removeEventListener: (type: string, fn: Listener) => { if (type === 'storage') storageListeners.delete(fn); },
  };
});

describe('local flag store', () => {
  it('reads what was stored, false when nothing is', async () => {
    const { readLocalFlag } = await import('./localFlag');
    expect(readLocalFlag('k')).toBe(false);
    storage.set('k', '1');
    expect(readLocalFlag('k')).toBe(true);
  });

  it('a write reaches every reader of the key in this document, and only them', async () => {
    const { subscribeLocalFlag, writeLocalFlag, readLocalFlag } = await import('./localFlag');
    const a = vi.fn(); const b = vi.fn(); const other = vi.fn();
    subscribeLocalFlag('k', a); subscribeLocalFlag('k', b); subscribeLocalFlag('other', other);
    writeLocalFlag('k', true);
    expect(readLocalFlag('k')).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('a change made in another document (a project iframe, another tab) reaches readers here', async () => {
    const { subscribeLocalFlag, readLocalFlag } = await import('./localFlag');
    const reader = vi.fn();
    const stop = subscribeLocalFlag('k', reader);
    storage.set('k', '1');
    storageListeners.forEach((fn) => fn({ key: 'k', newValue: '1' }));
    expect(reader).toHaveBeenCalledTimes(1);
    expect(readLocalFlag('k')).toBe(true);
    stop();
    storageListeners.forEach((fn) => fn({ key: 'k', newValue: '0' }));
    expect(reader).toHaveBeenCalledTimes(1);
  });
});
