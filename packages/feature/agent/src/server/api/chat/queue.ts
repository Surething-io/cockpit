import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { enqueue, editQueue, listQueueViews, parseIncomingMessages, parseQueueEdit, viewQueue } from '../../sessionQueue';
// Loaded for its side effect: it hands the queue its dispatch (setQueueDispatcher). A queue
// resumed or filled on an idle session right after a restart has no other way to get it.
import '../../engines/orchestrator';

// `runtime` / `dynamic` live in the route shim (src/app/api/chat/queue/route.ts).

/**
 * /api/chat/queue — messages waiting for the session's current run to finish
 * (see sessionQueue.ts). Live changes are pushed as `session-queue` over the
 * global-state socket; GET is for a window that (re)connects.
 *
 *   GET  ?sessionId=…                       → one queue
 *   GET                                      → every non-empty queue
 *   POST { key, cwd, messages, afterLiveRun } → append (starts at once when idle)
 *   POST { sessionId, edit: {action, …} }    → remove / update / reorder / resume / clear
 *
 * `key` / `sessionId` is any key the session ever had — its id, or the provisional run id a
 * new session started under; views list those aliases so a window holding one follows.
 * Each message may carry its own `id`; a retry with the same ids adds nothing.
 */
export const GET = handler((request) =>
  Effect.sync(() => {
    const sessionId = new URL(request.url).searchParams.get('sessionId');
    return ok(sessionId ? { queue: viewQueue(sessionId) } : { queues: listQueueViews() });
  })
);

export const POST = handler((request) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(request)) as Record<string, unknown>;
    if (body.edit !== undefined) {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'missing' }));
      }
      const edit = parseQueueEdit(body.edit);
      if (typeof edit === 'string') return yield* Effect.fail(new ValidationError({ field: 'edit', reason: edit }));
      const view = editQueue(body.sessionId, edit);
      // The item was already sent or removed by another window: not an error, the
      // caller just refreshes to the current queue.
      return ok({ queue: view ?? viewQueue(body.sessionId), stale: view === null });
    }
    const key = typeof body.key === 'string' && body.key ? body.key : null;
    if (!key) return yield* Effect.fail(new ValidationError({ field: 'key', reason: 'missing' }));
    const parsed = parseIncomingMessages(body.messages);
    const messages = typeof parsed !== 'string' && parsed.length === 0 ? 'messages missing' : parsed;
    if (typeof messages === 'string') return yield* Effect.fail(new ValidationError({ field: 'messages', reason: messages }));
    const cwd = typeof body.cwd === 'string' ? body.cwd : '';
    return ok({ queue: enqueue({ key, cwd, messages, afterLiveRun: body.afterLiveRun === true }) });
  })
);
