import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { createConnectedDevices, publishConnectedDevices } from './connectedDevices';
import { GET } from './api/connected-devices';

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1';
const peer = { address: '192.0.2.20', transport: 'direct' as const };

describe('connected devices', () => {
  it('groups matching connections, expires unresponsive ones and releases them on close', async () => {
    let now = 0;
    const registry = createConnectedDevices(() => now);
    await Effect.runPromise(Effect.gen(function* () {
      expect(yield* registry.read).toEqual([]);
      yield* Effect.scoped(Effect.gen(function* () {
        const receivedPong = yield* registry.observe(peer, iphone);
        const [device] = yield* registry.read;
        expect(device).toMatchObject({ ...peer, platform: 'iPhone', browser: 'Safari', connections: 1 });
        yield* Effect.scoped(Effect.gen(function* () {
          yield* registry.observe(peer, iphone);
          yield* registry.observe({ address: null, transport: 'proxy' });
          expect(yield* registry.read).toMatchObject([
            { id: device.id, connections: 2 },
            { address: null, transport: 'proxy', platform: 'unknown', connections: 1 },
          ]);
        }));
        expect(yield* registry.read).toMatchObject([{ id: device.id, connections: 1 }]);
        now += 66_000;
        expect(yield* registry.read).toEqual([]);
        receivedPong();
        expect(yield* registry.read).toMatchObject([{ id: device.id, connections: 1 }]);
      }));
      expect(yield* registry.read).toEqual([]);
    }));
  });

  it('only returns the live list to the local settings client', async () => {
    const registry = createConnectedDevices();
    publishConnectedDevices(registry.read);
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registry.observe(peer, iphone);
      const response = yield* Effect.promise(() => GET(new Request('http://localhost/api/remote-access/devices', {
        headers: { 'x-cockpit-local': '1' },
      })));
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        devices: [{ address: peer.address, browser: 'Safari' }],
      });

      const remote = yield* Effect.promise(() => GET(new Request('http://cockpit.test/api/remote-access/devices')));
      expect(remote.status).toBe(403);
    })));
  });
});
