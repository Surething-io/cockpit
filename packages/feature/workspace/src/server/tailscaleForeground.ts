/** One foreground `tailscale serve` rule in front of one private loopback listener. */
import { spawn } from 'node:child_process';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { Effect, Exit, Scope } from 'effect';
import { cliFailure, type inspectTailscale, tailscaleEnv, TailscaleError } from './tailscaleCli';

export type ServeInstance = { scope: Scope.CloseableScope; closed: Promise<void>; url: string };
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

export const closeScope = (scope: Scope.CloseableScope) => Scope.close(scope, Exit.void);

/** Serve `createServer` on a tailnet HTTPS port, until the returned scope closes. */
export function launchServe(options: {
  readonly root: string;
  readonly createServer: () => Server;
  readonly endpoint: Effect.Effect.Success<ReturnType<typeof inspectTailscale>>;
}) {
  return Effect.gen(function* () {
    const { url, executable, port } = options.endpoint;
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
