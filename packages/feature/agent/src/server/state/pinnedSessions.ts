/**
 * The favorites file. `changePinned` is the only way to write it (shared/pinnedSession.ts
 * has the rule). Storage says "pin" where the UI says favorite — see PinnedSessionsPanel.
 */
import { Effect } from 'effect';
import { FSError, type NotFoundError, type ValidationError } from '@cockpit/effect-core';
import type { SessionSearchService } from '@cockpit/effect-services';
import { PINNED_SESSIONS_FILE, encodePath, readJsonFileForUpdate, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import { readProjectTitles } from '../../effect/sessionTitles';
import { PINNED_SESSIONS_MESSAGE, withPinnedChange, type PinnedChange, type PinnedSession } from '../../shared/pinnedSession';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { locateSession } from '../api/sessions/sessionCwd';

/** The favorites in the user's order. A malformed file is an error, never an empty list. */
export const readPinnedSessions: Effect.Effect<PinnedSession[], FSError> = Effect.tryPromise({
  try: () => readJsonFileForUpdate<PinnedSession[]>(PINNED_SESSIONS_FILE, []),
  catch: (cause) => new FSError({ path: PINNED_SESSIONS_FILE, op: 'read', cause }),
});

/** Apply one change to the favorites as they are now and tell every window; false when it changed nothing. */
export const changePinned = (change: PinnedChange): Effect.Effect<boolean, FSError> =>
  Effect.gen(function* () {
    if (change.type === 'unstar') {
      // An old entry may carry the only copy of a custom title: keep it before the entry goes.
      const entry = (yield* readPinnedSessions).find((s) => s.sessionId === change.sessionId);
      if (entry) yield* readProjectTitles(encodePath(entry.cwd));
    }
    const changed = yield* Effect.tryPromise({
      try: () => withFileLock(PINNED_SESSIONS_FILE, async () => {
        const list = await readJsonFileForUpdate<PinnedSession[]>(PINNED_SESSIONS_FILE, []);
        // The title is the session's own, never stored here.
        const next = withPinnedChange(list, change.type === 'star' ? { type: 'star', cwd: change.cwd, sessionId: change.sessionId } : change);
        if (next === list) return false;
        await writeJsonFile(PINNED_SESSIONS_FILE, next);
        return true;
      }),
      catch: (cause) => new FSError({ path: PINNED_SESSIONS_FILE, op: 'write', cause }),
    });
    if (changed) yield* Effect.sync(() => broadcastToGlobalState({ type: PINNED_SESSIONS_MESSAGE }));
    return changed;
  });

/**
 * Star or unstar one session by its id; `changed` is false when it already was so. A
 * favorite is found by its own entry, so it can be unstarred after its
 * transcript is gone. An id nothing knows is a 404 either way.
 */
export const starSession = (
  sessionId: string,
  starred: boolean,
  given?: string,
): Effect.Effect<{ cwd: string; changed: boolean }, NotFoundError | ValidationError | FSError, SessionSearchService> =>
  Effect.gen(function* () {
    const entry = (yield* readPinnedSessions).find((s) => s.sessionId === sessionId);
    const cwd = entry?.cwd ?? (yield* locateSession(sessionId, given));
    return { cwd, changed: yield* changePinned(starred ? { type: 'star', sessionId, cwd } : { type: 'unstar', sessionId }) };
  });
