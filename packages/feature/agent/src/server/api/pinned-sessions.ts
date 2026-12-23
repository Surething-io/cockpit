import { attachEngines, getSessionTitle } from '../state/globalState';
import { changePinned } from '../state/pinnedSessions';
/**
 * /api/pinned-sessions — P6 migration
 *
 * JSON file CRUD template (similar to /api/projects):
 * - GET reads ~/.cockpit/pinned-sessions.json; on failure falls back to an empty array
 * - POST { change } applies one change to it (shared/pinnedSession.ts); a whole list, as
 *   older pages send, is refused: it would undo whatever was changed since that page read it
 */
import { Effect } from "effect"
import {
  PINNED_SESSIONS_FILE,
  readJsonFile,
} from "@cockpit/shared-utils"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { FSError, ValidationError } from "@cockpit/effect-core"

import { isPinnedChange, type PinnedSession } from '../../shared/pinnedSession';
export type { PinnedSession } from '../../shared/pinnedSession';

export const GET = handler(() =>
  Effect.gen(function* () {
    const sessions = yield* Effect.tryPromise({
      try: () =>
        readJsonFile<PinnedSession[]>(PINNED_SESSIONS_FILE, []),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => [] as PinnedSession[]))
    const enriched = yield* Effect.forEach(sessions, (session) => Effect.tryPromise({
      try: async () => ({ cwd: session.cwd, sessionId: session.sessionId, title: await getSessionTitle(session.cwd, session.sessionId) }),
      catch: (cause) => new FSError({ path: PINNED_SESSIONS_FILE, op: 'read', cause }),
    }), { concurrency: 8 })
    // Engine straight from each project's persisted map, NOT from the recent
    // feed: a favourite is kept precisely because it may be old, and the feed
    // only holds the newest ~100 sessions.
    const withEngines = yield* Effect.promise(() => attachEngines(enriched))
    return ok({ sessions: withEngines })
  })
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const change = ((yield* parseJsonRaw(req)) as { change?: unknown } | null)?.change
    if (!isPinnedChange(change)) {
      return yield* Effect.fail(
        new ValidationError({ field: "change", reason: "must be one change to the favorites; reload the page if it is from an older version" })
      )
    }
    yield* changePinned(change)
    return ok({ success: true })
  })
)
