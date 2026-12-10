import { Effect } from 'effect';
import { handler, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { dispatchChat } from '../../engines/orchestrator';
import { bailianSpec } from '../../engines/bailian';
import type { DispatchParams } from '../../engines/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Thin Next.js mount point — dispatch lives in engines/bailian.
export const POST = handler((request) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(request)) as DispatchParams;
    const outcome = yield* Effect.promise(() => dispatchChat(bailianSpec, body, request));
    if (!outcome.ok) {
      return new Response(JSON.stringify({ error: outcome.error }), {
        status: outcome.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return Response.json({ runKey: outcome.runKey, sessionId: outcome.sessionId, startedAt: outcome.startedAt });
  })
);
