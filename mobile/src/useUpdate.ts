import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { isReleaseHash, readRelease, updateFor } from './release.mjs';

// The desktop app's source (desktop/src/main.mjs): a file in the newest npm package.
const LATEST_URL = 'https://cdn.jsdelivr.net/npm/@surething/cockpit@latest/desktop-checksums.json';
const INTERVAL_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 10_000;
const KEY = 'release';

type Release = ReturnType<typeof readRelease>;
interface Asked { at: number; release: Release }
const own = { version: Constants.expoConfig?.version ?? '', shellHash: Constants.expoConfig?.extra?.shellHash as unknown };
// iOS is released as source: there is nothing to download.
const canUpdate = Platform.OS === 'android' && isReleaseHash(own.shellHash);

async function askLatest(): Promise<Asked | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    // The CDN lets a client keep the file for days; a cached one would hide a new release.
    const res = await fetch(LATEST_URL, { credentials: 'omit', cache: 'no-store', signal: abort.signal });
    return res.ok ? { at: Date.now(), release: readRelease(await res.json()) } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** This app's version, and a newer one. Asks by itself once a day, and then only speaks up if there is one. */
export function useUpdate() {
  const [release, setRelease] = useState<Release>(null);
  const [state, setState] = useState<'pending' | 'latest' | 'failed' | null>(null);
  const askedAt = useRef(0);
  const asking = useRef<ReturnType<typeof askLatest>>(null);

  const ask = useCallback(async () => {
    asking.current ??= askLatest().finally(() => { asking.current = null; });
    const asked = await asking.current;
    if (!asked) return false;
    askedAt.current = asked.at;
    setRelease(asked.release);
    void AsyncStorage.setItem(KEY, JSON.stringify(asked)).catch(() => {});
    return true;
  }, []);
  const check = useCallback(async () => {
    setState('pending');
    setState(await ask() ? 'latest' : 'failed');
  }, [ask]);

  useEffect(() => {
    if (!canUpdate) return;
    const askIfDue = () => {
      const age = Date.now() - askedAt.current;
      if (age < 0 || age >= INTERVAL_MS) void ask(); // below 0 the clock was set back
    };
    const loaded = AsyncStorage.getItem(KEY).then((text) => {
      const saved = JSON.parse(text ?? 'null') as Asked | null;
      if (typeof saved?.at !== 'number') return;
      askedAt.current = saved.at;
      setRelease(saved.release);
    }).catch(() => {});
    void loaded.then(askIfDue);
    const listener = AppState.addEventListener('change', (now) => {
      if (now !== 'active') return;
      setState(null); // what was said earlier may no longer be so
      void loaded.then(askIfDue);
    });
    return () => listener.remove();
  }, [ask]);

  return { version: own.version, newer: updateFor(own, release), state, check: canUpdate ? check : undefined };
}
export type Update = ReturnType<typeof useUpdate>;
