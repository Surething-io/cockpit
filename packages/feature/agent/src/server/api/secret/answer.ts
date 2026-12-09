/**
 * POST /api/secret/answer
 * Body: { secretId: string, value: string } to submit, { secretId, cancel: true } to decline.
 *
 * Hands the value to the request waiting under `secretId` (see server/secretRequests.ts).
 * 404 when nothing is waiting — already answered, expired, or its run ended.
 */
import { Effect } from 'effect';
import { NotFoundError, ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { answerSecret } from '../../secretRequests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const raw = yield* parseJsonRaw(req);
    const body = raw && typeof raw === 'object' ? raw as { secretId?: unknown; value?: unknown; cancel?: unknown } : {};
    if (typeof body.secretId !== 'string' || !body.secretId) {
      return yield* Effect.fail(new ValidationError({ field: 'secretId', reason: 'required' }));
    }
    const cancel = body.cancel === true;
    if (!cancel && typeof body.value !== 'string') {
      return yield* Effect.fail(new ValidationError({ field: 'value', reason: 'a string is required unless cancel is true' }));
    }
    const delivered = yield* answerSecret(body.secretId, cancel ? null : body.value as string);
    if (!delivered) return yield* Effect.fail(new NotFoundError({ resource: 'secret request', id: body.secretId }));
    return ok({ ok: true });
  })
);
