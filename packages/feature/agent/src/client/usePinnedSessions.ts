import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { PINNED_SESSIONS_MESSAGE, withPinnedChange, type PinnedChange, type PinnedSession } from '../shared/pinnedSession';
import { globalStateFeedUrlForPage } from './globalStateFeed';
import { changePinnedSessions, loadPinnedSessions } from './effect/pinnedSessionsClient';

export type { PinnedSession };

export function usePinnedSessions() {
  const [pinnedSessions, setPinnedSessions] = useState<PinnedSession[]>([]);
  const revision = useRef(0);
  const pendingSaves = useRef(0);
  const readRequest = useRef(0);
  const saves = useMemo(() => Effect.unsafeMakeSemaphore(1), []);

  // Load
  const reload = useCallback(() => {
    // The last pending change reads the list again when it is done.
    if (pendingSaves.current > 0) return;
    const startedAtRevision = revision.current;
    const request = ++readRequest.current;
    BrowserRuntime.runPromise(
      loadPinnedSessions.pipe(
        Effect.match({
          onSuccess: (data) => {
            if (request === readRequest.current && startedAtRevision === revision.current && pendingSaves.current === 0) {
              setPinnedSessions(data.sessions || []);
            }
          },
          onFailure: () => {
            /* silent — v1 .catch(()=>{}) */
          },
        })
      )
    );
  }, []);

  useEffect(() => { reload(); }, [reload]);

  // The server tells every frame of every window when the list changed; what changed
  // before the socket was open, the first time included, has to be read.
  useWebSocket({
    url: globalStateFeedUrlForPage(),
    onMessage: (message) => {
      if ((message as { type?: string } | null)?.type === PINNED_SESSIONS_MESSAGE) reload();
    },
    onOpen: reload,
  });

  // Shown at once, then sent as the change it is — never as this frame's whole list.
  const change = useCallback((next: PinnedChange) => {
    revision.current++;
    pendingSaves.current++;
    setPinnedSessions((list) => [...withPinnedChange(list, next)]);
    BrowserRuntime.runFork(saves.withPermits(1)(changePinnedSessions(next)).pipe(
      Effect.catchAll((error) => Effect.logWarning('Cannot save favorites', error)),
      // Saved or not, the server's list is the answer: others may have changed it too.
      Effect.ensuring(Effect.sync(() => { pendingSaves.current--; reload(); })),
    ));
  }, [reload, saves]);

  const isPinned = useCallback((sessionId: string) => {
    return pinnedSessions.some(s => s.sessionId === sessionId);
  }, [pinnedSessions]);

  const pinSession = useCallback((sessionId: string, cwd: string, title: string) => {
    change({ type: 'star', sessionId, cwd, title });
  }, [change]);

  const unpinSession = useCallback((sessionId: string) => {
    change({ type: 'unstar', sessionId });
  }, [change]);

  const reorder = useCallback((newSessions: PinnedSession[]) => {
    change({ type: 'reorder', sessionIds: newSessions.map((s) => s.sessionId) });
  }, [change]);

  return {
    pinnedSessions,
    isPinned,
    pinSession,
    unpinSession,
    reorder,
    reload,
  };
}
