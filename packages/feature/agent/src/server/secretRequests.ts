/**
 * Secret requests: a running agent asks the user for one value (a sudo password,
 * a one-time code) and gets it back without the value ever entering the run.
 *
 *   agent shell:  cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" …'
 *   → POST /api/secret/request (x-cockpit-run-id)  — held open until answered
 *   → run stream gets `system/secret_request` → the chat renders an input card
 *   → user submits → POST /api/secret/answer → the held request returns the value
 *
 * What reaches the run's event stream (and so every viewer, replay and the
 * recovery journal) is only the prompt, the requesting command line and the
 * outcome — never the value. The value exists in this process only for the
 * moment it is handed to the waiting request.
 *
 * Trust: the card shows the command that asked, because the value goes to that
 * command's stdout. An agent can capture it (`x=$(cockpit secret …)`); the card
 * is where the user sees that and declines. Same model as typing a password into
 * a terminal window an agent opened.
 *
 * Pinned to globalThis for the same reason as sessionRunHub: the request and the
 * answer arrive through separately bundled route modules.
 */
import { randomUUID } from 'crypto';
import { Deferred, Effect, Schedule } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { appendRun, isRunActive } from './sessionRunHub';

/** How long a request waits for the user before it is withdrawn. */
export const SECRET_REQUEST_TIMEOUT = '10 minutes';
/** How often a waiting request checks that its run is still alive. */
const RUN_CHECK_INTERVAL = '1 second';

export type SecretOutcome = 'submitted' | 'cancelled' | 'expired';

interface PendingSecret {
  runKey: string;
  answer: Deferred.Deferred<string | null>;
}

const g = globalThis as unknown as { __cockpitSecretRequests?: Map<string, PendingSecret> };
const pending: Map<string, PendingSecret> = g.__cockpitSecretRequests ?? (g.__cockpitSecretRequests = new Map());

/** Resolves when `signal` aborts — the requesting CLI went away. */
const aborted = (signal: AbortSignal | undefined) => signal
  ? Effect.async<void>((resume) => {
      if (signal.aborted) return resume(Effect.void);
      const onAbort = () => resume(Effect.void);
      signal.addEventListener('abort', onAbort, { once: true });
      return Effect.sync(() => signal.removeEventListener('abort', onAbort));
    })
  : Effect.never;

/**
 * Ask the user of run `runKey` for a value and wait for it. Succeeds with the
 * value, or with null when the user cancels, the run ends, the caller disconnects
 * or the request times out.
 */
export const awaitSecret = (
  runKey: string,
  request: { prompt: string; command?: string },
  signal?: AbortSignal,
): Effect.Effect<{ value: string | null; outcome: SecretOutcome }, ValidationError> => Effect.gen(function* () {
  if (!isRunActive(runKey)) {
    return yield* Effect.fail(new ValidationError({ field: 'x-cockpit-run-id', reason: 'no running session has this run id' }));
  }
  const secretId = randomUUID();
  const answer = yield* Deferred.make<string | null>();
  pending.set(secretId, { runKey, answer });
  appendRun(runKey, {
    type: 'system', subtype: 'secret_request', secretId, _ts: Date.now(),
    prompt: request.prompt, ...(request.command ? { command: request.command } : {}),
  });
  const runEnded = Effect.sync(() => isRunActive(runKey)).pipe(
    Effect.repeat({ schedule: Schedule.spaced(RUN_CHECK_INTERVAL), while: (active) => active }),
    Effect.as(null),
  );
  const value = yield* Effect.raceAll([
    Deferred.await(answer),
    runEnded,
    aborted(signal).pipe(Effect.as(null)),
    Effect.sleep(SECRET_REQUEST_TIMEOUT).pipe(Effect.as(null)),
  ]).pipe(Effect.ensuring(Effect.sync(() => pending.delete(secretId))));
  const outcome: SecretOutcome = value !== null ? 'submitted'
    : (yield* Deferred.isDone(answer)) ? 'cancelled' : 'expired';
  // Settles the card in every viewer. Dropped by appendRun when the run has already ended,
  // which is fine: the card belongs to a live bubble that the transcript then replaces.
  appendRun(runKey, { type: 'system', subtype: 'secret_resolved', secretId, outcome });
  return { value, outcome };
});

/** Deliver the user's answer (null = cancel). False when nothing is waiting under `secretId`. */
export const answerSecret = (secretId: string, value: string | null): Effect.Effect<boolean> => Effect.gen(function* () {
  const entry = pending.get(secretId);
  if (!entry) return false;
  return yield* Deferred.succeed(entry.answer, value);
});
