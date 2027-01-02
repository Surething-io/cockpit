'use client';

/**
 * The zone chosen in Settings for showing times ('' = this device's). It belongs
 * to the sidebar clock: with the clock off, times are in this device's zone.
 *
 * One value per frame, read once: every message bubble subscribes, so a read or
 * a BroadcastChannel per bubble would multiply with the transcript.
 */
import { useSyncExternalStore } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { onSettingsChanged } from '@cockpit/shared-api';
import { loadAgentSettings } from './effect/agentClient';

let zone = '';
let started = false;
const listeners = new Set<() => void>();

const load = () => {
  BrowserRuntime.runFork(loadAgentSettings<{ sidebarClock?: boolean; sidebarClockTimeZone?: string }>().pipe(
    Effect.tap((settings) => Effect.sync(() => {
      const next = settings.sidebarClock ? settings.sidebarClockTimeZone ?? '' : '';
      if (next === zone) return;
      zone = next;
      listeners.forEach((listener) => listener());
    })),
    Effect.orElse(() => Effect.void),
  ));
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    // Kept for the life of the page: bubbles come and go, the setting does not.
    onSettingsChanged(load);
    load();
  }
  return () => { listeners.delete(listener); };
}

export const useDisplayTimeZone = (): string => useSyncExternalStore(subscribe, () => zone, () => '');
