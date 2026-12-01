import { appendFile, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Chunk, Effect, Queue } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { DEFAULT_MAX_LOG_BYTES, rotateIfLarge } from '../../bin/rotateLog.mjs';
import type { AuthAuditEvent } from './auth';

const MAX_PENDING_EVENTS = 1024;
const MAX_BATCH_EVENTS = 64;

export function createAuthAudit(file: string): (event: AuthAuditEvent) => void {
  const queue = Effect.runSync(Queue.dropping<AuthAuditEvent>(MAX_PENDING_EVENTS));
  let writeFailed = false;
  let warnedAboutOverflow = false;

  const writeBatch = Effect.gen(function* () {
    const batch = yield* Queue.takeBetween(queue, 1, MAX_BATCH_EVENTS);
    const lines = Chunk.toReadonlyArray(batch).map(
      ({ time, ip, result }) => JSON.stringify({ time, ip, result }) + '\n',
    ).join('');
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const size = await stat(file).then(
          (info) => info.size,
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return 0;
            throw error;
          },
        );
        const rotateAt = DEFAULT_MAX_LOG_BYTES - Buffer.byteLength(lines);
        if (size >= rotateAt && !rotateIfLarge(file, rotateAt)) {
          throw new Error('Could not rotate the authentication audit log');
        }
        await appendFile(file, lines, { encoding: 'utf8', mode: 0o600 });
      },
      catch: (cause) => new FSError({ path: file, op: 'write', cause }),
    }).pipe(
      Effect.tap(() => Effect.sync(() => { writeFailed = false; })),
      Effect.catchTag('FSError', () => {
        if (writeFailed) return Effect.void;
        writeFailed = true;
        return Effect.logWarning('Could not write the authentication audit log');
      }),
    );
  });

  // One worker owns rotation and writes. Slow storage cannot queue an unbounded
  // number of writes or delay an authentication decision.
  Effect.runFork(Effect.forever(writeBatch));
  return (event) => {
    if (!Queue.unsafeOffer(queue, event) && !warnedAboutOverflow) {
      warnedAboutOverflow = true;
      Effect.runFork(Effect.logWarning('Authentication audit queue is full; some events were dropped'));
    }
  };
}
