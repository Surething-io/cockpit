import { Effect } from 'effect';
import { PermissionError, ValidationError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { activeAccessToken } from '@cockpit/shared-utils/remoteAccess';
import { tailscaleServeApi } from '../tailscaleServeService';

function serveRoute(operation: 'read' | 'enable' | 'disable') {
  return handler((req) => Effect.gen(function* () {
    if (req.headers.get('x-cockpit-local') !== '1') {
      return yield* new PermissionError({ action: 'manage', resource: 'Tailscale Serve' });
    }
    const service = tailscaleServeApi();
    if (!service) return yield* new ValidationError({ field: 'mode', reason: 'Tailscale Serve needs the Cockpit server' });
    const token = activeAccessToken();
    if (operation === 'enable' && !token) {
      return yield* new PermissionError({ action: 'enable without a token', resource: 'Tailscale Serve' });
    }
    const status = yield* operation === 'read' ? service.read : service.configure(operation === 'enable');
    const response = ok({ ...status, activeToken: status.url ? token : null });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }));
}

export const GET = serveRoute('read');
export const POST = serveRoute('enable');
export const DELETE = serveRoute('disable');
