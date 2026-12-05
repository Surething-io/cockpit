import { ManagedRuntime } from 'effect';
import { TAILSCALE_SERVE_CHANGED } from '../../packages/feature/workspace/src/tailscaleServe';
import {
  TailscaleServeService, makeTailscaleServeLayer, registerTailscaleServeApi, type TailscaleServeOptions,
} from '@cockpit/feature-workspace/server/tailscaleServeService';

export async function startTailscaleServe(
  options: Omit<TailscaleServeOptions, 'onChange'>,
  broadcast: (message: Record<string, unknown>) => void,
) {
  const runtime = ManagedRuntime.make(makeTailscaleServeLayer({
    ...options, onChange: () => broadcast({ type: TAILSCALE_SERVE_CHANGED }),
  }));
  const service = await runtime.runPromise(TailscaleServeService);
  const unregister = registerTailscaleServeApi(service);
  return () => {
    unregister();
    return runtime.dispose();
  };
}
