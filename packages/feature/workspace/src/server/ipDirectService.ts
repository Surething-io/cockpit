import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { Context, Effect, Layer, Ref, Schedule } from 'effect';
import { AppError, FSError, ValidationError } from '@cockpit/effect-core';
import { mutateJsonFile, readJsonFileForUpdate } from '@cockpit/shared-utils';
import { IP_DIRECT_CHANGED, type IpDirectStatus } from '../ipDirect';

export { IP_DIRECT_CHANGED };

type Configuration = Record<string, unknown> & { enabled: boolean; address: string | null };
type Listener = { server: Server; address: string; sockets: Set<Socket> };

export interface IpDirectOptions {
  readonly home: string;
  readonly port: number;
  readonly localHost: string;
  readonly hasToken: boolean;
  readonly createServer: () => Server;
  readonly onChange: () => void;
}

interface IpDirect {
  readonly read: Effect.Effect<IpDirectStatus>;
  readonly configure: (address: string | null) => Effect.Effect<IpDirectStatus, FSError | ValidationError>;
}

export const IpDirectService = Context.GenericTag<IpDirect>('@cockpit/IpDirectService');

export function availableInterfaceAddresses(): IpDirectStatus['addresses'] {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) =>
    (interfaces ?? []).filter(({ address, internal }) =>
      !internal && address !== '0.0.0.0' && address !== '::'
      // A browser cannot use the zone identifier needed by link-local IPv6.
      && !address.includes('%') && !/^fe[89ab][0-9a-f]:/i.test(address),
    ).map(({ address }) => ({ name, address })),
  );
}

const emptyConfiguration: Configuration = { enabled: false, address: null };

function decodeConfiguration(value: unknown): Configuration {
  const saved = value && typeof value === 'object' ? value as Record<string, unknown> : null;
  if (!saved || (saved.version !== undefined && saved.version !== 1)
    || typeof saved.enabled !== 'boolean'
    || (saved.address !== null && typeof saved.address !== 'string')
    || (saved.enabled && !saved.address)) {
    throw new Error('Unsupported direct IP configuration');
  }
  return { ...saved, enabled: saved.enabled, address: saved.address };
}

function bind(options: IpDirectOptions, address: string) {
  return Effect.tryPromise({
    try: () => new Promise<Listener>((resolve, reject) => {
      const server = options.createServer();
      const sockets = new Set<Socket>();
      const onError = (error: Error) => reject(error);
      server.on('connection', (socket: Socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
      });
      server.once('error', onError);
      server.listen({ host: address, port: options.port }, () => {
        server.off('error', onError);
        resolve({ server, address, sockets });
      });
    }),
    catch: (cause) => new AppError({ message: `Could not bind the direct IP listener on ${address}`, cause }),
  });
}

const close = ({ server, sockets }: Listener) => Effect.promise<void>(() => new Promise((resolve) => {
  for (const socket of sockets) socket.destroy();
  server.close(() => resolve());
}));

function desiredListener(
  config: Configuration | null, addresses: IpDirectStatus['addresses'], options: IpDirectOptions,
): { reason: IpDirectStatus['state']; address: string | null } {
  if (!config) return { reason: 'configuration', address: null };
  if (options.localHost !== '127.0.0.1' && options.localHost !== '::1') return { reason: 'binding', address: null };
  if (!options.hasToken) return { reason: 'token', address: null };
  if (!config.enabled) return { reason: 'available', address: null };
  if (addresses.some(({ address }) => address === config.address)) return { reason: 'available', address: config.address };
  return { reason: 'addressUnavailable', address: null };
}

export const makeIpDirectLayer = (options: IpDirectOptions) => Layer.scoped(
  IpDirectService,
  Effect.gen(function* () {
    const file = join(options.home, 'ip-direct.json');
    const mutex = yield* Effect.makeSemaphore(1);
    let config = yield* Effect.tryPromise({
      try: () => readJsonFileForUpdate<unknown>(file, emptyConfiguration).then(decodeConfiguration),
      catch: (cause) => new FSError({ op: 'read', path: file, cause }),
    }).pipe(Effect.orElseSucceed(() => null));

    let listener: Listener | undefined;
    yield* Effect.addFinalizer(() => mutex.withPermits(1)(Effect.suspend(() => listener ? close(listener) : Effect.void)));

    const snapshot = yield* Ref.make<IpDirectStatus>({
      enabled: false, address: null, addresses: [], state: 'configuration', url: null,
      canConfigure: false, canDisable: false,
    });

    const publish = (current: IpDirectStatus) => Ref.getAndSet(snapshot, current).pipe(
      Effect.tap((previous) => Effect.sync(() => {
        if (JSON.stringify(previous) !== JSON.stringify(current)) options.onChange();
      })),
      Effect.as(current),
    );

    const reconcile = (addresses: IpDirectStatus['addresses']) => Effect.gen(function* () {
      const desired = desiredListener(config, addresses, options);
      const status = {
        enabled: config?.enabled ?? false,
        address: config?.address ?? null,
        addresses,
        canConfigure: desired.reason !== 'configuration' && desired.reason !== 'binding' && desired.reason !== 'token',
        canDisable: config?.enabled === true,
      };
      let state = desired.reason;
      if (listener && (listener.address !== desired.address || !listener.server.listening)) {
        const previous = listener;
        listener = undefined;
        yield* publish({ ...status, state, url: null });
        yield* close(previous);
      }
      if (!listener && desired.address) {
        const result = yield* Effect.either(bind(options, desired.address));
        if (result._tag === 'Right') listener = result.right;
        else state = 'error';
      }
      const address = listener?.address;
      const url = address ? `http://${address.includes(':') ? `[${address}]` : address}:${options.port}` : null;
      return yield* publish({ ...status, state, url });
    });

    yield* reconcile(availableInterfaceAddresses());
    yield* Effect.forkScoped(
      mutex.withPermits(1)(Effect.suspend(() => reconcile(availableInterfaceAddresses())).pipe(Effect.uninterruptible))
        .pipe(Effect.repeat(Schedule.spaced('5 seconds')), Effect.delay('5 seconds')),
    );

    return IpDirectService.of({
      read: Ref.get(snapshot),
      configure: (address) => mutex.withPermits(1)(Effect.gen(function* () {
        const addresses = availableInterfaceAddresses();
        const current = yield* Ref.get(snapshot);
        if (!config || (address !== null && !current.canConfigure)) {
          return yield* new ValidationError({ field: 'mode', reason: 'Direct IP access needs a supported configuration, a local listener and an active token' });
        }
        if (address !== null && !addresses.some((item) => item.address === address)) {
          return yield* new ValidationError({ field: 'address', reason: 'choose an IP address assigned to a local network interface' });
        }
        config = yield* Effect.tryPromise({
          try: () => mutateJsonFile<Configuration>(file, emptyConfiguration, (existing) => {
            const saved = decodeConfiguration(existing);
            return { ...saved, version: 1, enabled: address !== null, address: address ?? saved.address };
          }),
          catch: (cause) => new FSError({ op: 'write', path: file, cause }),
        });
        return yield* reconcile(addresses);
      }).pipe(Effect.uninterruptible)),
    });
  }),
);

// The Next bundle and custom server have separate module instances. Publish only
// the route interface across that boundary. The runtime scope owns the listener.
const apiKey = Symbol.for('opencockpit.ipDirectApi');
const bridge = globalThis as typeof globalThis & { [apiKey]?: IpDirect };
export const ipDirectApi = () => bridge[apiKey];
export function registerIpDirectApi(service: IpDirect) {
  bridge[apiKey] = service;
  return () => { if (bridge[apiKey] === service) delete bridge[apiKey]; };
}
