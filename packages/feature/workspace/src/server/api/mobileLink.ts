import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { activeAccessToken } from '@cockpit/shared-utils/remoteAccess';

/**
 * GET /api/mobile-link — the access token a phone needs to open this server.
 *
 * Feeds the top bar's "open on phone" QR code, which encodes `/m?token=…`.
 * Handing the token to the caller discloses nothing new: server.mjs runs the
 * token gate before every route, so a remote caller only gets here by already
 * presenting the token, and loopback callers are exempt from the gate anyway.
 * `null` when token mode is off.
 */
export const GET = handler(() =>
  Effect.sync(() => {
    const response = ok({ token: activeAccessToken() || null });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }),
);
