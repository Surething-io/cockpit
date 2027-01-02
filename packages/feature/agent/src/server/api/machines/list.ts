/**
 * /api/machines — the user's other computers, by name (PDR-0016, server/machines.ts).
 *
 * GET → { machines }: name, address, online, and `allowed` for the calling session.
 * PUT { machines } → the desktop app hands over its list. It opens nothing.
 */
import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { grantedMachines, listMachines, saveMachines, sessionOfRun } from '../../machines';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler((req) => Effect.gen(function* () {
  const allowed = yield* grantedMachines(sessionOfRun(req.headers.get('x-cockpit-run-id')));
  return ok({ machines: (yield* listMachines).map((m) => ({ ...m, allowed: allowed.has(m.id) })) });
}));

export const PUT = handler((req) => Effect.gen(function* () {
  const body = (yield* parseJsonRaw(req)) as { machines?: unknown } | null;
  return ok({ machines: yield* saveMachines(body?.machines) });
}));
