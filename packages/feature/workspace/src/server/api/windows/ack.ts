/** POST /api/windows/ack { callId } — a window received a window-call. See ../../windows.ts. */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { ackCall } from '../../windows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { callId?: string } | null;
    if (typeof body?.callId !== 'string') return yield* Effect.fail(new ValidationError({ field: 'callId', reason: 'missing' }));
    return ok({ ok: yield* ackCall(body.callId) });
  })
);
