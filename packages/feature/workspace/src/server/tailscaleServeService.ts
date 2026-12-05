import { spawn } from 'node:child_process';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { Context, Effect, Exit, Layer, Scope } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { readJsonFileForUpdate, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import type { TailscaleServeStatus } from '../tailscaleServe';
import { cliFailure, inspectTailscale, tailscaleEnv, TailscaleError } from './tailscaleCli';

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

type Instance = { scope: Scope.CloseableScope; closed: Promise<void>; url: string };
type Listener = { server: Server; port: number; sockets: Set<Socket> };
const listener = (createServer: () => Server) => Effect.tryPromise({
  try: () => new Promise<Listener>((resolve, reject) => {
    const server = createServer();
    const sockets = new Set<Socket>();
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      if (address && typeof address === 'object') resolve({ server, sockets, port: address.port });
      else reject(new Error('No loopback listener address'));
    });
  }),
  catch: (cause) => new TailscaleError({ state: 'error', cause }),
});

const closeListener = ({ server, sockets }: Listener) => Effect.promise(() => new Promise<void>((resolve) => {
  for (const socket of sockets) socket.destroy();
  server.close(() => resolve());
}));

function foreground(root: string, executable: string, port: number, target: number, expectedUrl: string) {
  const worker = spawn(process.execPath, [
    join(root, 'bin', 'tailscale-serve-worker.mjs'),
    executable, 'serve', '--bg=false', `--https=${port}`, `http://127.0.0.1:${target}`,
  ], { env: tailscaleEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  worker.stdin.on('error', () => {});
  let errorText = '';
  worker.stderr.on('data', (chunk) => { errorText = (errorText + String(chunk)).slice(-4096); });
  const closed = new Promise<void>((resolve) => worker.once('close', () => resolve()));
  const ready = new Promise<TailscaleError | null>((resolve) => {
    let output = '';
    worker.stdout.on('data', (chunk) => {
      output = (output + String(chunk)).slice(-4096);
      if (output.split(/\s+/).some((item) => item === expectedUrl || item === expectedUrl + '/')) resolve(null);
    });
    worker.on('error', (error) => resolve(cliFailure(error)));
    void closed.then(() => resolve(cliFailure({ stderr: errorText })));
  });
  return { worker, closed, ready };
}

const closeScope = (scope: Scope.CloseableScope) => Scope.close(scope, Exit.void);

function launch(options: TailscaleServeOptions) {
  return Effect.gen(function* () {
    const { url, executable, port } = yield* inspectTailscale(options.port);
    const scope = yield* Scope.make();
    const result = yield* Scope.extend(Effect.gen(function* () {
      const backend = yield* Effect.acquireRelease(listener(options.createServer), closeListener);
      const service = yield* Effect.acquireRelease(
        Effect.try({ try: () => foreground(options.root, executable, port, backend.port, url), catch: cliFailure }),
        ({ worker, closed }) => Effect.promise(() => { worker.stdin.end(); return closed; }),
      );
      const error = yield* Effect.interruptible(Effect.promise(() => service.ready)).pipe(
        Effect.timeoutFail({ duration: '10 seconds', onTimeout: () => new TailscaleError({ state: 'error' }) }),
      );
      if (error) return yield* error;
      return { scope, closed: service.closed, url };
    }), scope).pipe(Effect.exit);
    if (Exit.isFailure(result)) {
      yield* closeScope(scope);
      return yield* result;
    }
    return result.value;
  });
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
    let instance: Instance | undefined;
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
      const result = yield* Effect.either(launch(options));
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
