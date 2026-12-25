import { createServer } from 'node:http';
import { Effect, Layer } from 'effect';
import { expect, it, vi } from 'vitest';
import { TailscaleServeService, tailscaleServeApi } from '@cockpit/feature-workspace/server/tailscaleServeService';
import { OpenedPortsService } from '@cockpit/feature-workspace/server/openedPortsService';
import { startTailscaleServe } from './tailscaleServeRuntime';

const calls: string[] = [];
const status = { enabled: false, url: null, state: 'off' } as const;

vi.mock('@cockpit/feature-workspace/server/tailscaleServeService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  makeTailscaleServeLayer: () => Layer.succeed(TailscaleServeService, {
    read: Effect.succeed(status),
    configure: (enabled: boolean) => Effect.sync(() => { calls.push(`serve ${enabled}`); return status; }),
  }),
}));
vi.mock('@cockpit/feature-workspace/server/openedPortsService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  makeOpenedPortsLayer: () => Layer.succeed(OpenedPortsService, {
    read: Effect.succeed([]), open: () => Effect.succeed(null), close: () => Effect.void,
    closeAll: Effect.sync(() => { calls.push('close all ports'); }),
  }),
}));

it('closes every opened port when remote access is turned off, and only then', async () => {
  const stop = await startTailscaleServe({
    home: '/unused', root: '/unused', port: 3457, hasToken: true, createServer: () => createServer(),
  }, () => {});
  await Effect.runPromise(tailscaleServeApi()!.configure(true));
  expect(calls).toEqual(['serve true']);
  expect(await Effect.runPromise(tailscaleServeApi()!.configure(false))).toEqual(status);
  expect(calls).toEqual(['serve true', 'serve false', 'close all ports']);
  await stop();
});
