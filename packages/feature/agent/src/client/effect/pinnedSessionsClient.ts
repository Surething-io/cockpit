import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import type { PinnedChange, PinnedSession } from '../../shared/pinnedSession';

export const loadPinnedSessions = Effect.tryPromise({
  try: async () => {
    const response = await fetch('/api/pinned-sessions');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as { sessions?: PinnedSession[] };
  },
  catch: (cause) => new AppError({ message: 'Cannot load favorites', cause }),
});

/** Apply one change on the server; it tells every window, this one included. */
export const changePinnedSessions = (change: PinnedChange) => Effect.tryPromise({
  try: async () => {
    const response = await fetch('/api/pinned-sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ change }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  },
  catch: (cause) => new AppError({ message: 'Cannot save favorites', cause }),
});
