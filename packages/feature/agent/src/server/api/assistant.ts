/**
 * The assistant session (PDR-0007).
 *
 * GET  → { session: { cwd, sessionId } | null, asking }
 * POST { sessionId, cwd?, marked } → { session } — every window is told.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { ASSISTANT_MESSAGE, markAssistant, readAssistant } from '../state/assistant';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(() => readAssistant.pipe(Effect.map((state) => ok(state))));

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { sessionId?: unknown; cwd?: unknown; marked?: unknown } | null;
    const { sessionId, cwd, marked } = body ?? {};
    if (typeof sessionId !== 'string' || !sessionId) return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'missing' }));
    if (cwd !== undefined && typeof cwd !== 'string') return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'must be a path' }));
    if (typeof marked !== 'boolean') return yield* Effect.fail(new ValidationError({ field: 'marked', reason: 'must be true or false' }));
    const session = yield* markAssistant(sessionId, marked, cwd);
    yield* Effect.sync(() => broadcastToGlobalState({ type: ASSISTANT_MESSAGE }));
    return ok({ session });
  })
);
