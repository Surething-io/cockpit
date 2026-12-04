import { Effect } from 'effect';
import { PermissionError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { readConnectedDevices } from '../connectedDevices';

export const GET = handler((req) =>
  Effect.gen(function* () {
    if (req.headers.get('x-cockpit-local') !== '1') {
      return yield* new PermissionError({ action: 'view', resource: 'connected devices' });
    }
    const devices = yield* readConnectedDevices;
    const response = ok({ devices });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }),
);
