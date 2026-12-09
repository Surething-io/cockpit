/**
 * POST /api/secret/request
 * Header: x-cockpit-run-id: $COCKPIT_RUN_ID — the run whose chat shows the input card
 * Body:   { prompt: string, command?: string }
 *
 * Held open until the user answers in the chat (see server/secretRequests.ts).
 * Responds { value } — a string when submitted, null when cancelled or expired —
 * plus { outcome }. Backs `cockpit secret`.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { awaitSecret } from '../../secretRequests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PROMPT = 500;
const MAX_COMMAND = 2000;

export const POST = handler((req) =>
  Effect.gen(function* () {
    const runKey = req.headers.get('x-cockpit-run-id');
    if (!runKey) return yield* Effect.fail(new ValidationError({ field: 'x-cockpit-run-id', reason: 'required' }));
    const raw = yield* parseJsonRaw(req);
    const body = raw && typeof raw === 'object' ? raw as { prompt?: unknown; command?: unknown } : {};
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return yield* Effect.fail(new ValidationError({ field: 'prompt', reason: 'a non-empty string is required' }));
    }
    const command = typeof body.command === 'string' && body.command.trim() ? body.command.slice(0, MAX_COMMAND) : undefined;
    const result = yield* awaitSecret(runKey, { prompt: body.prompt.trim().slice(0, MAX_PROMPT), command }, req.signal);
    return ok(result);
  })
);
