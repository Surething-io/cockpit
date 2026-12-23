/**
 * GET /api/sessions/recent[?status=running|unread][&starred=1][&cwd=<abs dir>]
 *
 * `cockpit session list` (PDR-0004): the recent sessions of every project,
 * newest first, list fields only — /api/global-state serves the same sessions
 * with their full text for the search panel. Reading it marks nothing as read.
 *
 * The recent feed keeps at most 100 sessions. With `starred`, the favorites that
 * aged out of it are included, in the user's order; those have no `lastActive`.
 */
import { Effect } from 'effect';
import { FSError, ValidationError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { GLOBAL_STATE_FILE } from '@cockpit/shared-utils';
import { buildSessionLink } from '@cockpit/shared-utils/sessionLink';
import type { SessionStatus } from '../../../shared/sessionDto';
import { isRunActive } from '../../sessionRunHub';
import { FULL_SNAPSHOT_LIMIT, attachEngines, getGlobalSessionsSnapshot, getSessionTitle } from '../../state/globalState';
import { readPinnedSessions } from '../../state/pinnedSessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUS = { loading: 'running', unread: 'unread', normal: 'idle' } as const satisfies Record<SessionStatus, string>;
const FILTERS = ['running', 'unread'];

interface Row { sessionId: string; cwd: string; engine?: string; title?: string; status: SessionStatus; lastActive?: number }

export const GET = handler((req) =>
  Effect.gen(function* () {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const cwd = searchParams.get('cwd');
    const starredOnly = searchParams.get('starred') === '1';
    if (status !== null && !FILTERS.includes(status)) {
      return yield* Effect.fail(new ValidationError({ field: 'status', reason: `must be one of ${FILTERS.join(', ')}` }));
    }
    const recent: Row[] = yield* Effect.tryPromise({
      try: () => getGlobalSessionsSnapshot(FULL_SNAPSHOT_LIMIT),
      catch: (cause) => new FSError({ path: GLOBAL_STATE_FILE, op: 'read', cause }),
    });
    const pinned = yield* readPinnedSessions;
    const pinnedIds = new Set(pinned.map((s) => s.sessionId));

    let rows = recent;
    if (starredOnly) {
      const known = new Map(recent.map((s) => [s.sessionId, s]));
      const all = yield* Effect.forEach(pinned, (s): Effect.Effect<Row, FSError> => {
        const row = known.get(s.sessionId);
        if (row) return Effect.succeed(row);
        return Effect.tryPromise({
          try: async () => ({
            sessionId: s.sessionId, cwd: s.cwd, title: await getSessionTitle(s.cwd, s.sessionId),
            status: isRunActive(s.sessionId) ? 'loading' as const : 'normal' as const,
          }),
          catch: (cause) => new FSError({ path: s.cwd, op: 'read', cause }),
        });
      }, { concurrency: 8 });
      rows = yield* Effect.promise(() => attachEngines(all));
    }
    const sessions = rows
      .map((s) => ({
        sessionId: s.sessionId, status: STATUS[s.status], engine: s.engine ?? 'claude', title: s.title, cwd: s.cwd,
        ...(s.lastActive !== undefined ? { lastActive: s.lastActive } : {}),
        starred: pinnedIds.has(s.sessionId), link: buildSessionLink(s.cwd, s.sessionId),
      }))
      .filter((s) => (!status || s.status === status) && (!cwd || s.cwd === cwd));
    return ok({ sessions });
  })
);
