import type { Server } from 'node:http';
import { join } from 'node:path';
import { Context, Effect, Layer } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { readJsonFileForUpdate, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import type { TailscaleServeStatus } from '../tailscaleServe';
import { inspectTailscale, selectServePort } from './tailscaleCli';
import { closeScope, launchServe, type ServeInstance } from './tailscaleForeground';

interface TailscaleServe {
  readonly read: Effect.Effect<TailscaleServeStatus>;
  readonly configure: (enabled: boolean) => Effect.Effect<TailscaleServeStatus, FSError>;
}

export interface TailscaleServeOptions {
  readonly home: string;
  readonly root: string;
  readonly port: number;
  readonly hasToken: boolean;
  readonly createServer: () => Server;
  readonly onChange: () => void;
}

export const TailscaleServeService = Context.GenericTag<TailscaleServe>('@cockpit/TailscaleServeService');

export const makeTailscaleServeLayer = (options: TailscaleServeOptions) => Layer.scoped(
  TailscaleServeService,
  Effect.gen(function* () {
    const file = join(options.home, 'tailscale-dns.json');
    const owner = yield* Effect.scope;
    const mutex = yield* Effect.makeSemaphore(1);
    const saved = yield* Effect.tryPromise({
      try: () => readJsonFileForUpdate<unknown>(file, { enabled: false }),
      catch: (cause) => new FSError({ op: 'read', path: file, cause }),
    }).pipe(Effect.either);
    let status: TailscaleServeStatus = {
      enabled: saved._tag === 'Right' && (saved.right as { enabled?: unknown } | null)?.enabled === true,
      url: null,
      state: !options.hasToken ? 'token' : saved._tag === 'Left' ? 'error' : 'off',
    };
    let instance: ServeInstance | undefined;
    const publish = (next: TailscaleServeStatus) => {
      status = next;
      options.onChange();
      return status;
    };

    const stop = Effect.suspend(() => {
      const previous = instance;
      instance = undefined;
      return previous ? closeScope(previous.scope) : Effect.void;
    });
    yield* Effect.addFinalizer(() => mutex.withPermits(1)(stop));

    const save = (enabled: boolean) => Effect.tryPromise({
      try: () => withFileLock(file, () => writeJsonFile(file, { enabled })),
      catch: (cause) => new FSError({ op: 'write', path: file, cause }),
    });

    const enable = (persist: boolean) => Effect.gen(function* () {
      if (!options.hasToken) return publish({ ...status, state: 'token' });
      if (instance) return status;
      publish({ ...status, state: 'starting' });
      const result = yield* Effect.either(inspectTailscale((config) => selectServePort(config, options.port)).pipe(
        Effect.flatMap((endpoint) => launchServe({ ...options, endpoint })),
      ));
      if (result._tag === 'Left') return publish({ ...status, state: result.left.state });
      const next = result.right;
      instance = next;
      if (persist) {
        yield* save(true).pipe(Effect.tapError(() => stop.pipe(Effect.tap(() => Effect.sync(() => {
          publish({ ...status, state: 'error' });
        })))));
      }
      yield* Effect.forkIn(Effect.interruptible(Effect.promise(() => next.closed).pipe(
        Effect.zipRight(mutex.withPermits(1)(Effect.suspend(() => {
          if (instance !== next) return Effect.void;
          return stop.pipe(Effect.tap(() => Effect.sync(() => {
            publish({ enabled: true, url: null, state: 'error' });
          })));
        }))),
      )), owner);
      return publish({ enabled: true, url: next.url, state: 'active' });
    });

    if (status.enabled && options.hasToken) {
      yield* Effect.forkScoped(mutex.withPermits(1)(enable(false).pipe(Effect.uninterruptible)));
    }

    return TailscaleServeService.of({
      read: Effect.sync(() => status),
      configure: (enabled) => mutex.withPermits(1)(Effect.uninterruptible(enabled ? enable(true) : Effect.gen(function* () {
        yield* save(false);
        yield* stop;
        return publish({ enabled: false, url: null, state: options.hasToken ? 'off' : 'token' });
      }))),
    });
  }),
);

// Route code runs in a separate bundle from the custom server.
const apiKey = Symbol.for('opencockpit.tailscaleServeApi');
const bridge = globalThis as typeof globalThis & { [apiKey]?: TailscaleServe };
export const tailscaleServeApi = () => bridge[apiKey];
export function registerTailscaleServeApi(service: TailscaleServe) {
  bridge[apiKey] = service;
  return () => { if (bridge[apiKey] === service) delete bridge[apiKey]; };
}
