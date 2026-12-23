/**
 * Which session is the user's assistant (PDR-0007): a mark on an ordinary
 * session, at most one at a time. Marking another moves it.
 */
import { Effect } from 'effect';
import { FSError, type NotFoundError, type ValidationError } from '@cockpit/effect-core';
import type { SessionSearchService } from '@cockpit/effect-services';
import { ASSISTANT_FILE, readJsonFileForUpdate, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import type { AssistantSession, AssistantState } from '../../shared/assistant';
import { locateSession } from '../api/sessions/sessionCwd';
import { listRunSecrets } from '../secretRequests';
import { getRunInfo } from '../sessionRunHub';

export { ASSISTANT_MESSAGE } from '../../shared/assistant';

interface AssistantFile { session?: AssistantSession | null }

const readSession = async (): Promise<AssistantSession | null> => {
  const { session } = await readJsonFileForUpdate<AssistantFile>(ASSISTANT_FILE, {});
  return session && typeof session.cwd === 'string' && typeof session.sessionId === 'string'
    ? { cwd: session.cwd, sessionId: session.sessionId } : null;
};

export const readAssistant: Effect.Effect<AssistantState, FSError> = Effect.tryPromise({
  try: readSession,
  catch: (cause) => new FSError({ path: ASSISTANT_FILE, op: 'read', cause }),
}).pipe(Effect.map((session) => ({
  session,
  asking: !!session && listRunSecrets().some((r) => (getRunInfo(r.runKey)?.sessionId ?? r.runKey) === session.sessionId),
})));

/**
 * Mark `sessionId` as the assistant, or take the mark off it. Taking it off a
 * session that is not the assistant changes nothing — a window that has not
 * heard of the new one must not clear it — and works after its transcript is gone.
 */
export const markAssistant = (
  sessionId: string,
  marked: boolean,
  given?: string,
): Effect.Effect<AssistantSession | null, NotFoundError | ValidationError | FSError, SessionSearchService> =>
  Effect.gen(function* () {
    const next = marked ? { cwd: yield* locateSession(sessionId, given), sessionId } : null;
    return yield* Effect.tryPromise({
      try: () => withFileLock(ASSISTANT_FILE, async () => {
        const current = await readSession();
        if (!next && current?.sessionId !== sessionId) return current;
        await writeJsonFile(ASSISTANT_FILE, { session: next });
        return next;
      }),
      catch: (cause) => new FSError({ path: ASSISTANT_FILE, op: 'write', cause }),
    });
  });
