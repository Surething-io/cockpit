/**
 * POST /api/pinned-sessions/star { sessionId, cwd?, starred } — star or unstar one session.
 *
 * `cockpit session <id> star / unstar` (PDR-0004): finds the session's project itself.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { starSession } from '../state/pinnedSessions';
import { buildSessionLink } from '@cockpit/shared-utils/sessionLink';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { sessionId?: string; cwd?: string; starred?: boolean } | null;
    const { sessionId, cwd, starred } = body ?? {};
    if (typeof sessionId !== 'string' || !sessionId) return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'missing' }));
    if (cwd !== undefined && typeof cwd !== 'string') return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'must be a path' }));
    if (typeof starred !== 'boolean') return yield* Effect.fail(new ValidationError({ field: 'starred', reason: 'must be true or false' }));
    const result = yield* starSession(sessionId, starred, cwd);
    return ok({ sessionId, starred, ...result, link: buildSessionLink(result.cwd, sessionId) });
  })
);
