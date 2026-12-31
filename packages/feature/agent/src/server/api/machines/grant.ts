/**
 * POST /api/machines/grant { requestId, machineId, token, addresses } → { reachable }
 *
 * The desktop app, after the user allowed a session's request to use another computer: the
 * credential that computer issued for it (PDR-0016, server/machines.ts).
 */
import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { acceptGrant } from '../../machines';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) => Effect.gen(function* () {
  const raw = yield* parseJsonRaw(req);
  return ok(yield* acceptGrant(raw && typeof raw === 'object' ? raw : {}));
}));
