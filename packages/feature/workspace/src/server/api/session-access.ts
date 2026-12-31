/**
 * /api/session-access — chat sessions of other computers that may use this one (PDR-0016).
 *
 * POST   { label } → { id, credential, serverId, addresses }: a credential for one session.
 *        The desktop app asks for it after the user allowed that session, signed in here.
 *        `addresses` is where this Cockpit can be reached from elsewhere.
 * GET    → { sessions }: who has access. Never a credential.
 * DELETE { id? } → { ended }: take one back, or all of them.
 *
 * Such a session cannot get here itself: its credential opens the `--on` endpoints only
 * (src/lib/auth.ts).
 */
import { Effect } from 'effect';
import { AppError, FSError, ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import {
  SESSION_ACCESS_FILE_NAME, issueSessionAccess, listSessionAccess, revokeSessionAccess,
} from '@cockpit/shared-utils/sessionAccess';
import { ipDirectApi } from '../ipDirectService';
import { tailscaleServeApi } from '../tailscaleServeService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_LABEL = 100;

const bodyOf = (raw: unknown) => (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
const writeError = (cause: unknown) => new FSError({ op: 'write', path: SESSION_ACCESS_FILE_NAME, cause });

const privateResponse = (body: unknown) => {
  const response = ok(body);
  response.headers.set('Cache-Control', 'no-store');
  return response;
};

export const GET = handler(() => Effect.sync(() => privateResponse({ sessions: listSessionAccess() })));

export const POST = handler((req) => Effect.gen(function* () {
  const { label } = bodyOf(yield* parseJsonRaw(req));
  if (typeof label !== 'string' || !label.trim()) {
    return yield* new ValidationError({ field: 'label', reason: 'say whose session it is' });
  }
  const serverId = process.env.COCKPIT_SERVER_ID;
  if (!serverId) return yield* new AppError({ message: 'This Cockpit has no server id' });
  const direct = ipDirectApi();
  const serve = tailscaleServeApi();
  const urls = [serve ? (yield* serve.read).url : null, direct ? (yield* direct.read).url : null];
  const issued = yield* Effect.tryPromise({ try: () => issueSessionAccess(label.trim().slice(0, MAX_LABEL)), catch: writeError });
  return privateResponse({ ...issued, serverId, addresses: urls.filter(Boolean) });
}));

export const DELETE = handler((req) => Effect.gen(function* () {
  const { id } = bodyOf(yield* parseJsonRaw(req));
  if (id !== undefined && typeof id !== 'string') return yield* new ValidationError({ field: 'id', reason: 'a string, or left out for all' });
  const ended = yield* Effect.tryPromise({ try: () => revokeSessionAccess(id), catch: writeError });
  return privateResponse({ ended });
}));
