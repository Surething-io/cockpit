import type { Server } from 'node:http';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { OPENED_PORTS_CHANGED } from '@cockpit/shared-utils/localService';
import { TAILSCALE_SERVE_CHANGED } from '../../packages/feature/workspace/src/tailscaleServe';
import {
  TailscaleServeService, makeTailscaleServeLayer, registerTailscaleServeApi, type TailscaleServeOptions,
} from '@cockpit/feature-workspace/server/tailscaleServeService';
import {
  OpenedPortsService, makeOpenedPortsLayer, registerOpenedPortsApi,
} from '@cockpit/feature-workspace/server/openedPortsService';
import type { LocalPortProxy } from '@cockpit/feature-workspace/server/localPortProxy';

export async function startTailscaleServe(
  options: Omit<TailscaleServeOptions, 'onChange' | 'createServer'> & {
    /** Without a proxy the server is Cockpit itself; both sit behind the same request gate. */
    readonly createServer: (proxy?: LocalPortProxy) => Server;
  },
  broadcast: (message: Record<string, unknown>) => void,
) {
  const runtime = ManagedRuntime.make(Layer.merge(
    makeTailscaleServeLayer({
      ...options,
      createServer: () => options.createServer(),
      onChange: () => broadcast({ type: TAILSCALE_SERVE_CHANGED }),
    }),
    makeOpenedPortsLayer({ ...options, onChange: () => broadcast({ type: OPENED_PORTS_CHANGED }) }),
  ));
  const serve = await runtime.runPromise(TailscaleServeService);
  const ports = await runtime.runPromise(OpenedPortsService);
  const unregisterPorts = registerOpenedPortsApi(ports);
  const unregisterServe = registerTailscaleServeApi({
    ...serve,
    // Turning remote access off means all of it, not only Cockpit's own address.
    configure: (enabled) => serve.configure(enabled).pipe(Effect.tap(() => enabled ? Effect.void : ports.closeAll)),
  });
  return () => {
    unregisterServe();
    unregisterPorts();
    return runtime.dispose();
  };
}
