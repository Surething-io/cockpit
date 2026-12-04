import { createHash } from 'node:crypto';
import { Effect } from 'effect';
import type { ConnectedDevice, DevicePeer } from '../connectedDevices';
export type { DevicePeer };

export const DEVICE_HEARTBEAT_MS = 30_000;
const DEVICE_EXPIRY_MS = 2 * DEVICE_HEARTBEAT_MS + 5_000;

function browserInfo(agent: string): Pick<ConnectedDevice, 'platform' | 'browser'> {
  const platform = /iPad|Macintosh.*Mobile\//i.test(agent) ? 'iPad'
    : /iPhone|iPod/i.test(agent) ? 'iPhone'
    : /Android/i.test(agent) ? 'Android'
    : /Windows/i.test(agent) ? 'Windows'
    : /Macintosh|Mac OS X/i.test(agent) ? 'macOS'
    : /Linux|CrOS/i.test(agent) ? 'Linux' : 'unknown';
  const browser = /(?:Edg|EdgiOS|EdgA)\//i.test(agent) ? 'Edge'
    : /(?:OPR|OPiOS)\//i.test(agent) ? 'Opera'
    : /SamsungBrowser\//i.test(agent) ? 'Samsung Internet'
    : /(?:Firefox|FxiOS)\//i.test(agent) ? 'Firefox'
    : /(?:Chrome|CriOS|Chromium)\//i.test(agent) ? 'Chrome'
    : /Safari\//i.test(agent) ? 'Safari' : null;
  return { platform, browser };
}

interface Presence {
  readonly device: Omit<ConnectedDevice, 'connections'>;
  seenAt: number;
}

/** Each registration belongs to the WebSocket handler's scope. */
export function createConnectedDevices(now = Date.now) {
  const active = new Set<Presence>();

  const observe = (peer: DevicePeer, userAgent = '') => Effect.acquireRelease(
    Effect.sync(() => {
      const agent = userAgent.slice(0, 512);
      const key = JSON.stringify([peer.address, peer.transport, agent]);
      const id = createHash('sha256').update(key).digest('hex').slice(0, 24);
      const presence: Presence = { device: { ...peer, id, ...browserInfo(agent) }, seenAt: now() };
      active.add(presence);
      return presence;
    }),
    (presence) => Effect.sync(() => { active.delete(presence); }),
  ).pipe(Effect.map((presence) => () => { presence.seenAt = now(); }));

  const read = Effect.sync((): ConnectedDevice[] => {
    const cutoff = now() - DEVICE_EXPIRY_MS;
    const devices = new Map<string, ConnectedDevice>();
    for (const { device, seenAt } of active) {
      if (seenAt <= cutoff) continue;
      const existing = devices.get(device.id);
      devices.set(device.id, { ...device, connections: (existing?.connections ?? 0) + 1 });
    }
    return [...devices.values()];
  });

  return { observe, read };
}

// The custom server owns live connections. The Next bundle can only read the snapshot.
const readerKey = Symbol.for('opencockpit.connectedDevicesRead');
const bridge = globalThis as typeof globalThis & { [readerKey]?: Effect.Effect<ConnectedDevice[]> };

export function publishConnectedDevices(read: Effect.Effect<ConnectedDevice[]>) {
  bridge[readerKey] = read;
}

export const readConnectedDevices = Effect.suspend(() => bridge[readerKey] ?? Effect.succeed([]));
