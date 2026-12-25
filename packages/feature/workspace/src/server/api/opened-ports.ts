import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { isLoopbackHost, type OpenPortResult } from '@cockpit/shared-utils/localService';
import { openedPortsApi } from '../openedPortsService';

// Not limited to the machine itself, unlike the other remote access routes: the phone is
// where a localhost link fails, and whoever is signed in already has a terminal (PDR-0008).
function portsRoute(operation: 'read' | 'open' | 'close') {
  return handler((req) => Effect.gen(function* () {
    const service = openedPortsApi();
    if (!service) return yield* new ValidationError({ field: 'mode', reason: 'Opening a port needs the Cockpit server' });
    let failure: OpenPortResult['failure'] = null;
    if (operation !== 'read') {
      const { host, port, confirmed } = ((yield* parseJsonRaw(req)) ?? {}) as Record<string, unknown>;
      if (typeof host !== 'string' || !isLoopbackHost(host)) {
        return yield* new ValidationError({ field: 'host', reason: 'must be a loopback address' });
      }
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) {
        return yield* new ValidationError({ field: 'port', reason: 'must be a port number from 1 to 65535' });
      }
      // The request gate has checked that a present Origin is Cockpit's own.
      if (operation === 'open') {
        failure = yield* service.open({ host, port }, {
          confirmed: confirmed === true, cockpitOrigin: req.headers.get('origin') ?? '',
        });
      } else yield* service.close({ host, port });
    }
    const response = ok({ ports: yield* service.read, failure } satisfies OpenPortResult);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }));
}

export const GET = portsRoute('read');
export const POST = portsRoute('open');
export const DELETE = portsRoute('close');
