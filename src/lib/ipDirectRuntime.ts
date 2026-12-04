import { ManagedRuntime } from 'effect';
import {
  IP_DIRECT_CHANGED, IpDirectService, makeIpDirectLayer, registerIpDirectApi, type IpDirectOptions,
} from '@cockpit/feature-workspace/server/ipDirectService';

export async function startIpDirect(
  options: Omit<IpDirectOptions, 'onChange'>,
  broadcast: (message: Record<string, unknown>) => void,
) {
  const runtime = ManagedRuntime.make(makeIpDirectLayer({
    ...options, onChange: () => broadcast({ type: IP_DIRECT_CHANGED }),
  }));
  const service = await runtime.runPromise(IpDirectService);
  const unregister = registerIpDirectApi(service);
  return () => {
    unregister();
    return runtime.dispose();
  };
}
