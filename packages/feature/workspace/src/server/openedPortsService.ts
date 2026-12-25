/**
 * Ports of local web services opened to the tailnet, one confirmed port at a time (PDR-0009).
 * Kept in memory on purpose: after a restart another service may own the port.
 */
import type { Server } from 'node:http';
import { connect } from 'node:net';
import { Context, Effect, Layer } from 'effect';
import { loopbackAddresses, serviceAddress, type LocalService, type OpenedPort, type OpenPortFailure } from '@cockpit/shared-utils/localService';
import { createLocalPortProxy, type LocalPortProxy } from './localPortProxy';
import { inspectTailscale, selectOpenedPort } from './tailscaleCli';
import { closeScope, launchServe, type ServeInstance } from './tailscaleForeground';

interface OpenRequest {
  /** The user said yes to opening it; without that only a port already open is given. */
  readonly confirmed: boolean;
  /** Where the asking page has Cockpit open. */
  readonly cockpitOrigin: string;
}

interface OpenedPorts {
  readonly read: Effect.Effect<readonly OpenedPort[]>;
  readonly open: (service: LocalService, request: OpenRequest) => Effect.Effect<OpenPortFailure | null>;
  readonly close: (service: LocalService) => Effect.Effect<void>;
  readonly closeAll: Effect.Effect<void>;
}

export interface OpenedPortsOptions {
  readonly root: string;
  readonly port: number;
  readonly hasToken: boolean;
  /** Must put the request gate in front of the proxy. */
  readonly createServer: (proxy: LocalPortProxy) => Server;
  readonly onChange: () => void;
}

type Opened = LocalService & { readonly instance: ServeInstance; readonly cockpit: Set<string> };

const isListening = (host: string, port: number) => Effect.async<boolean>((resume) => {
  const socket = connect({ host, port, timeout: 2000 });
  const done = (listening: boolean) => {
    socket.destroy();
    resume(Effect.succeed(listening));
  };
  socket.once('connect', () => done(true));
  socket.once('timeout', () => done(false));
  socket.once('error', () => done(false));
});

/** The IP that answers for a service; `localhost` alone names two. */
const listeningAddress = ({ host, port }: LocalService) => Effect.gen(function* () {
  for (const address of loopbackAddresses(host)) if (yield* isListening(address, port)) return address;
  return null;
});

/** The login cookie reaches an opened port only from Cockpit on the same host, over HTTPS as well. */
const sharesLogin = (cockpitOrigin: string, url: string) => {
  if (!URL.canParse(cockpitOrigin)) return false;
  const origin = new URL(cockpitOrigin);
  return origin.protocol === 'https:' && origin.hostname === new URL(url).hostname;
};

export const OpenedPortsService = Context.GenericTag<OpenedPorts>('@cockpit/OpenedPortsService');

export const makeOpenedPortsLayer = (options: OpenedPortsOptions) => Layer.scoped(
  OpenedPortsService,
  Effect.gen(function* () {
    const owner = yield* Effect.scope;
    const mutex = yield* Effect.makeSemaphore(1);
    const opened = new Map<string, Opened>();

    const stop = (key: string) => Effect.suspend(() => {
      const entry = opened.get(key);
      if (!entry) return Effect.void;
      opened.delete(key);
      return closeScope(entry.instance.scope).pipe(Effect.tap(() => Effect.sync(options.onChange)));
    });
    const closeAll = mutex.withPermits(1)(Effect.uninterruptible(
      Effect.suspend(() => Effect.forEach([...opened.keys()], stop, { concurrency: 'unbounded', discard: true })),
    ));
    yield* Effect.addFinalizer(() => closeAll);

    const open = (service: LocalService, { confirmed, cockpitOrigin }: OpenRequest): Effect.Effect<OpenPortFailure | null> => Effect.gen(function* () {
      const { host, port } = service;
      const key = serviceAddress(service);
      if (!options.hasToken) return 'token';
      // Through the proxy a request looks local, which Cockpit answers with more than a signed-in one.
      if (port === options.port) return 'cockpit';
      const existing = opened.get(key);
      if (existing) {
        if (!sharesLogin(cockpitOrigin, existing.instance.url)) return 'otherAddress';
        existing.cockpit.add(cockpitOrigin);
        return null;
      }
      if (!confirmed) return 'closed';
      const address = yield* listeningAddress(service);
      if (!address) return 'notListening';
      const cockpit = new Set([cockpitOrigin]);
      const result = yield* Effect.either(Effect.gen(function* () {
        const endpoint = yield* inspectTailscale((config) => selectOpenedPort(config, port, options.port));
        if (!sharesLogin(cockpitOrigin, endpoint.url)) return null;
        return yield* launchServe({
          root: options.root, endpoint,
          createServer: () => options.createServer(createLocalPortProxy({ service, address, cockpit })),
        });
      }));
      if (result._tag === 'Left') return result.left.state;
      const instance = result.right;
      if (!instance) return 'otherAddress';
      opened.set(key, { host, port, instance, cockpit });
      // Tailscale stopped or the rule was removed elsewhere: the address no longer answers.
      yield* Effect.forkIn(Effect.interruptible(Effect.promise(() => instance.closed)).pipe(
        Effect.zipRight(mutex.withPermits(1)(Effect.suspend(() =>
          opened.get(key)?.instance === instance ? stop(key) : Effect.void))),
      ), owner);
      options.onChange();
      return null;
    });

    return OpenedPortsService.of({
      read: Effect.sync(() => [...opened.values()].map(({ host, port, instance }) => ({ host, port, url: instance.url }))
        .sort((a, b) => a.port - b.port || a.host.localeCompare(b.host))),
      open: (service, request) => mutex.withPermits(1)(Effect.uninterruptible(open(service, request))),
      closeAll,
      close: (service) => mutex.withPermits(1)(Effect.uninterruptible(stop(serviceAddress(service)))),
    });
  }),
);

// Route code runs in a separate bundle from the custom server.
const apiKey = Symbol.for('opencockpit.openedPortsApi');
const bridge = globalThis as typeof globalThis & { [apiKey]?: OpenedPorts };
export const openedPortsApi = () => bridge[apiKey];
export function registerOpenedPortsApi(service: OpenedPorts) {
  bridge[apiKey] = service;
  return () => { if (bridge[apiKey] === service) delete bridge[apiKey]; };
}
