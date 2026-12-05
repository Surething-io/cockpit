'use client';

import { useCallback, useState } from 'react';
import { useWebSocket } from '@cockpit/shared-ui';
import type { GlobalSession } from '../GlobalSessionMonitor';
import { MOBILE_GLOBAL_STATE_FEED_URL } from '../globalStateFeed';

/**
 * The realtime /ws/global-state feed for /m, owned once by MobileApp and handed to
 * both screens: the session list renders it, and the chat's project-history sheet
 * reads its running/unread marks. One socket instead of one per consumer.
 *
 * `now` advances with every frame — the list's relative times are cut against it so
 * they refresh as the feed does, not on a timer of their own.
 */
export function useGlobalSessions(initialSessions?: GlobalSession[]) {
  // SSR snapshot from /m page.tsx paints first; the first frame replaces it.
  const [sessions, setSessions] = useState<GlobalSession[]>(() => initialSessions ?? []);
  const [now, setNow] = useState(() => Date.now());

  const handleMessage = useCallback((msg: unknown) => {
    const parsed = msg as { type?: string; data?: { sessions?: GlobalSession[] } };
    if (parsed.type !== 'global-state' || !parsed.data) return;
    setSessions(parsed.data.sessions || []);
    setNow(Date.now());
  }, []);

  // The whole retained list (up to 100), not the desktop's top 20 — on the phone
  // this list is the main way back into a session. Must match page.tsx's SSR limit,
  // or the first frame would shrink the list it painted. Shared with the title
  // bridge on this page (one socket) — see globalStateFeed.ts.
  useWebSocket({ url: MOBILE_GLOBAL_STATE_FEED_URL, onMessage: handleMessage, reconnectOnResume: true });

  return { sessions, now };
}
