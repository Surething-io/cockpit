'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { IP_DIRECT_CHANGED, type IpDirectView } from '../ipDirect';
import { loadIpDirect } from './effect/workspaceClient';

type Snapshot = { status?: IpDirectView; failed: boolean };
const initial: Snapshot = { failed: false };
const currentServerSnapshot = () => initial;
const listeners = new Set<() => void>();
let current = initial;
const getSnapshot = () => current;
let refreshing = false;
let invalidated = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function refreshIpDirectStatus() {
  if (refreshing) {
    invalidated = true;
    return;
  }
  refreshing = true;
  void BrowserRuntime.runPromiseExit(loadIpDirect()).then((exit) => {
    refreshing = false;
    if (invalidated) {
      // A change arrived after this request started. Read again before publishing.
      invalidated = false;
      refreshIpDirectStatus();
      return;
    }
    current = exit._tag === 'Success' ? { status: exit.value, failed: false } : { failed: true };
    for (const listener of listeners) listener();
  });
}

export function useIpDirectStatus(enabled = true) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, currentServerSnapshot);
  useWebSocket({
    url: '/ws/global-state',
    enabled,
    onOpen: refreshIpDirectStatus,
    onMessage: (message) => {
      if ((message as { type?: string } | null)?.type === IP_DIRECT_CHANGED) refreshIpDirectStatus();
    },
  });
  useEffect(() => {
    if (!enabled) return;
    refreshIpDirectStatus();
    window.addEventListener('focus', refreshIpDirectStatus);
    return () => window.removeEventListener('focus', refreshIpDirectStatus);
  }, [enabled]);
  return enabled ? snapshot : initial;
}
