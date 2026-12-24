'use client';

import { useCallback, useRef, useState } from 'react';
import { useWebSocket } from '@cockpit/shared-ui';
import type { GlobalSession } from '../GlobalSessionMonitor';
import { sessionKey, usePromptSuggestions } from '../usePromptSuggestions';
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

  const promptSuggestions = usePromptSuggestions(100);
  const setSuggestion = promptSuggestions.set;
  const running = useRef(new Set<string>());
  const handleMessage = useCallback((msg: unknown) => {
    const parsed = msg as { type?: string; data?: { sessions?: GlobalSession[] } };
    if (parsed.type !== 'global-state' || !parsed.data) return;
    const rows = parsed.data.sessions || [];
    // A turn started elsewhere also consumes the previous prediction.
    // Only clear on a new run: Claude may deliver its next suggestion before
    // the final loading frame of the current run.
    const next = new Set<string>();
    for (const row of rows) {
      if (row.status !== 'loading') continue;
      const id = sessionKey(row.cwd, row.sessionId);
      if (!running.current.has(id)) setSuggestion(row.cwd, row.sessionId, null);
      next.add(id);
    }
    running.current = next;
    setSessions(rows);
    setNow(Date.now());
  }, [setSuggestion]);

  // The whole retained list (up to 100), not the desktop's top 20 — on the phone
  // this list is the main way back into a session. Must match page.tsx's SSR limit,
  // or the first frame would shrink the list it painted. Shared with the title
  // bridge on this page (one socket) — see globalStateFeed.ts.
  useWebSocket({ url: MOBILE_GLOBAL_STATE_FEED_URL, onMessage: handleMessage, reconnectOnResume: true });

  return { sessions, now, promptSuggestions };
}
