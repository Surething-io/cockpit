'use client';

/**
 * Detect that the server has been replaced under a still-open tab.
 *
 * The failure this prevents: `cockpit update` (or any restart onto a new build)
 * swaps .next-prod, so the server now serves a different BUILD_ID. A tab that
 * was already open — a standalone PWA window can sit there for days — still
 * holds the previous build's content-hashed chunk URLs. Those files are gone,
 * so the next route change or lazy import 404s and the app blanks out. The
 * WebSocket meanwhile reconnects perfectly happily, so nothing looks wrong
 * until it breaks.
 *
 * A same-build restart also changes the server ID and gets a restart notice.
 *
 * Trigger is the WS reconnect rather than a timer: a server restart always
 * drops the sockets, so that is both the earliest and the cheapest signal —
 * no polling on an app whose whole point is to sit open all day.
 */
import { useEffect, useState } from 'react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { onWsReconnect } from '@cockpit/shared-ui';
import { loadServerIdentity, type ServerIdentity } from './effect/workspaceClient';

declare global {
  interface Window {
    __COCKPIT_BUILD_ID__?: string | null;
    __COCKPIT_SERVER_ID__?: string | null;
  }
}

type ServerChange = 'updated' | 'restarted' | null;

export function detectServerChange(page: ServerIdentity, server: ServerIdentity): ServerChange {
  if (page.buildId && server.buildId && page.buildId !== server.buildId) return 'updated';
  if (page.serverId && server.serverId && page.serverId !== server.serverId) return 'restarted';
  return null;
}

export function useServerBuildGuard(enabled: boolean): ServerChange {
  const [change, setChange] = useState<ServerChange>(null);
  useEffect(() => {
    if (!enabled || change) return;
    const page = { buildId: window.__COCKPIT_BUILD_ID__, serverId: window.__COCKPIT_SERVER_ID__ };
    if (!page.buildId && !page.serverId) return;

    let cancelled = false;

    const check = async () => {
      if (cancelled) return;
      const exit = await BrowserRuntime.runPromiseExit(loadServerIdentity());
      // Offline or still restarting — the next reconnect retries.
      if (cancelled || exit._tag !== 'Success') return;
      const next = detectServerChange(page, exit.value);
      if (next) setChange(next);
    };

    const unsubscribe = onWsReconnect(check);
    // The server may have already restarted before this tab's first socket opened.
    void check();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enabled, change]);

  return change;
}
