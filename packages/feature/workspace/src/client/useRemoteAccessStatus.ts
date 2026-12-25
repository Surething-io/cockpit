'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { loadOpenedPorts } from '@cockpit/shared-api';
import { OPENED_PORTS_CHANGED } from '@cockpit/shared-utils/localService';
import { IP_DIRECT_CHANGED } from '../ipDirect';
import { TAILSCALE_SERVE_CHANGED } from '../tailscaleServe';
import { loadIpDirect, loadTailscaleServe } from './effect/workspaceClient';

function remoteStatus<A, E>(load: () => Effect.Effect<A, E>, event: string) {
  type Snapshot = { status?: A; failed: boolean };
  const initial: Snapshot = { failed: false };
  const listeners = new Set<() => void>();
  let current = initial;
  let refreshing = false;
  let invalidated = false;
  const getSnapshot = () => current;
  const getServerSnapshot = () => initial;

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function refresh() {
    if (refreshing) {
      invalidated = true;
      return;
    }
    refreshing = true;
    void BrowserRuntime.runPromiseExit(load()).then((exit) => {
      refreshing = false;
      if (invalidated) {
        // A change arrived after this read started. Read again before publishing.
        invalidated = false;
        refresh();
        return;
      }
      current = exit._tag === 'Success' ? { status: exit.value, failed: false } : { failed: true };
      for (const listener of listeners) listener();
    });
  }

  function useStatus(enabled = true) {
    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    useWebSocket({
      url: '/ws/global-state',
      enabled,
      onOpen: refresh,
      onMessage: (message) => {
        if ((message as { type?: string } | null)?.type === event) refresh();
      },
    });
    useEffect(() => {
      if (!enabled) return;
      refresh();
      window.addEventListener('focus', refresh);
      return () => window.removeEventListener('focus', refresh);
    }, [enabled]);
    return enabled ? snapshot : initial;
  }

  return { refresh, useStatus };
}

export const { refresh: refreshIpDirectStatus, useStatus: useIpDirectStatus } = remoteStatus(loadIpDirect, IP_DIRECT_CHANGED);
export const { refresh: refreshTailscaleStatus, useStatus: useTailscaleStatus } = remoteStatus(loadTailscaleServe, TAILSCALE_SERVE_CHANGED);
export const { refresh: refreshOpenedPorts, useStatus: useOpenedPorts } = remoteStatus(loadOpenedPorts, OPENED_PORTS_CHANGED);
