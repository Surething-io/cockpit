/**
 * POST /api/mobile/scroll-freeze — keep what led up to a phone's scrolling freezing.
 *
 * The phone UI recovers by itself (client/mobile/scrollRescue.ts); the record is for finding out
 * why. It holds touch coordinates and element names only, and just the latest few.
 */
import { Effect } from 'effect';
import { FSError, ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { MOBILE_SCROLL_FREEZES_FILE, mutateJsonFile } from '@cockpit/shared-utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KEEP = 20;
const MAX_CHARS = 32_000;

export const POST = handler((req) => Effect.gen(function* () {
  const report = yield* parseJsonRaw(req);
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return yield* Effect.fail(new ValidationError({ field: 'report', reason: 'must be an object' }));
  }
  if (JSON.stringify(report).length > MAX_CHARS) {
    return yield* Effect.fail(new ValidationError({ field: 'report', reason: 'too large' }));
  }
  yield* Effect.tryPromise({
    try: () => mutateJsonFile<{ freezes: unknown[] }>(MOBILE_SCROLL_FREEZES_FILE, { freezes: [] }, ({ freezes }) => ({
      freezes: [...freezes, { at: new Date().toISOString(), ...report }].slice(-KEEP),
    })),
    catch: (cause) => new FSError({ path: MOBILE_SCROLL_FREEZES_FILE, op: 'write', cause }),
  });
  return ok({ success: true });
}).pipe(Effect.withSpan('mobile.scrollFreeze')));
