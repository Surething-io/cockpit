import { Effect } from 'effect';
import { PermissionError, ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { activeAccessToken } from '@cockpit/shared-utils/remoteAccess';
import { ipDirectApi } from '../ipDirectService';

function directRoute(operation: 'read' | 'enable' | 'disable') {
  return handler((req) => Effect.gen(function* () {
    if (req.headers.get('x-cockpit-local') !== '1') {
      return yield* new PermissionError({ action: 'manage', resource: 'direct IP access' });
    }
    const service = ipDirectApi();
    if (!service) return yield* new ValidationError({ field: 'mode', reason: 'Direct IP access needs the Cockpit server' });
    let address: string | null = null;
    if (operation === 'enable') {
      const body = (yield* parseJsonRaw(req)) as { address?: unknown } | null;
      if (typeof body?.address !== 'string' || !body.address) {
        return yield* new ValidationError({ field: 'address', reason: 'choose an IP address assigned to a local network interface' });
      }
      address = body.address;
    }
    const status = yield* operation === 'read' ? service.read : service.configure(address);
    // The locally authorized view pairs the current credential with the live
    // address in one response. WebSocket observers receive only an invalidation.
    const response = ok({ ...status, activeToken: status.url ? activeAccessToken() : null });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }));
}

export const GET = directRoute('read');
export const POST = directRoute('enable');
export const DELETE = directRoute('disable');
