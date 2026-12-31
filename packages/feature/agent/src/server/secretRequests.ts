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
 *
 * Without a run (a caller outside Cockpit — PDR-0004), the request becomes a
 * board card instead: it joins `listExternalSecrets`, every global-state client
 * is nudged with `secret-requests-changed` and fetches the list, and the card
 * names the caller (`x-cockpit-caller`) so the user can tell it from a request
 * made inside one of their sessions. Same answer route, same timeout.
 *
 * `cockpit ask` and `--confirm` wait the same way: a request with a `question`.
 * Its answer is ordinary text — shown on the settled card, not registered as a
 * secret (registering "yes" would redact that word everywhere).
 */
import { randomUUID } from 'crypto';
import { Deferred, Effect, Schedule } from 'effect';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { setSecretValues } from '@cockpit/shared-utils/redactSecrets';
import { ValidationError } from '@cockpit/effect-core';
import type { UserQuestion } from '../shared/userQuestion';
import { appendRun, isRunActive } from './sessionRunHub';

/** How long a request waits for the user before it is withdrawn. */
export const SECRET_REQUEST_TIMEOUT = '10 minutes';
/** How often a waiting request checks that its run is still alive. */
const RUN_CHECK_INTERVAL = '1 second';

export type SecretOutcome = 'submitted' | 'cancelled' | 'expired';

interface PendingSecret {
  /** The run whose chat shows the card; null for a board card. */
  runKey: string | null;
  /** What is asked, for a request made inside a run. */
  prompt?: string;
  /** Set when this is a question, not a secret. */
  question?: UserQuestion;
  answer: Deferred.Deferred<string | null>;
  /** Board cards only: what the card shows. */
  external?: ExternalSecret;
}

/** A board card: a request from a caller outside any Cockpit run. Never the value. */
export interface ExternalSecret {
  id: string;
  prompt: string;
  command?: string;
  question?: UserQuestion;
  caller: string;
  at: number;
  expiresAt: number;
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
  request: { prompt: string; command?: string; question?: UserQuestion },
  signal?: AbortSignal,
): Effect.Effect<{ value: string | null; outcome: SecretOutcome }, ValidationError> => Effect.gen(function* () {
  if (!isRunActive(runKey)) {
    return yield* Effect.fail(new ValidationError({ field: 'x-cockpit-run-id', reason: 'no running session has this run id' }));
  }
  const secretId = randomUUID();
  const answer = yield* Deferred.make<string | null>();
  pending.set(secretId, { runKey, answer, prompt: request.prompt, question: request.question });
  appendRun(runKey, {
    type: 'system', subtype: 'secret_request', secretId, _ts: Date.now(),
    prompt: request.prompt, ...(request.command ? { command: request.command } : {}),
    ...(request.question ? { question: request.question } : {}),
  });
  yield* notifyClients;
  const runEnded = Effect.sync(() => isRunActive(runKey)).pipe(
    Effect.repeat({ schedule: Schedule.spaced(RUN_CHECK_INTERVAL), while: (active) => active }),
    Effect.as(null),
  );
  const value = yield* Effect.raceAll([
    Deferred.await(answer),
    runEnded,
    aborted(signal).pipe(Effect.as(null)),
    Effect.sleep(SECRET_REQUEST_TIMEOUT).pipe(Effect.as(null)),
  ]).pipe(Effect.ensuring(Effect.sync(() => pending.delete(secretId)).pipe(Effect.zipRight(notifyClients))));
  const outcome: SecretOutcome = value !== null ? 'submitted'
    : (yield* Deferred.isDone(answer)) ? 'cancelled' : 'expired';
  // Settles the card in every viewer. Dropped by appendRun when the run has already ended,
  // which is fine: the card belongs to a live bubble that the transcript then replaces.
  appendRun(runKey, { type: 'system', subtype: 'secret_resolved', secretId, outcome,
    ...(request.question && value !== null ? { answer: value } : {}) });
  return { value, outcome };
});

/** Deliver the user's answer (null = cancel). False when nothing is waiting under `secretId`. */
export const answerSecret = (secretId: string, value: string | null): Effect.Effect<boolean> => Effect.gen(function* () {
  const entry = pending.get(secretId);
  if (!entry) return false;
  // The value is a secret for the rest of this server's life: a command that fails with
  // it in its error (a password echoed back) must not carry it into a log or an error.
  if (value && !entry.question) setSecretValues(`secret-request:${secretId}`, [value]);
  return yield* Deferred.succeed(entry.answer, value);
});

const SECRET_REQUEST_TIMEOUT_MS = 10 * 60_000;

/** Nudge every global-state client: the open requests changed (board cards, and the assistant bubble's mark). */
const notifyClients = Effect.sync(() => broadcastToGlobalState({ type: 'secret-requests-changed' }));

/** The runs that are held up by an open request, and what each asks. */
export function listRunSecrets(): { id: string; runKey: string; prompt: string; question: boolean }[] {
  return [...pending].flatMap(([id, p]) => (p.runKey ? [{ id, runKey: p.runKey, prompt: p.prompt ?? '', question: !!p.question }] : []));
}

/** An open request to use another computer (server/machines.ts), or null. */
export function machineRequest(id: string): { id: string; runKey: string; machineId: string } | null {
  const p = pending.get(id);
  return p?.runKey && p.question?.machine ? { id, runKey: p.runKey, machineId: p.question.machine.id } : null;
}

/** The board cards waiting for an answer, oldest first. */
export function listExternalSecrets(): ExternalSecret[] {
  return [...pending.values()]
    .flatMap((p) => (p.external ? [p.external] : []))
    .sort((a, b) => a.at - b.at);
}

/**
 * Ask the user for a value through a board card — the caller is not a Cockpit
 * run. Succeeds with the value, or with null when the user cancels, the caller
 * disconnects or the request times out.
 */
export const awaitExternalSecret = (
  request: { prompt: string; command?: string; question?: UserQuestion; caller: string },
  signal?: AbortSignal,
): Effect.Effect<{ value: string | null; outcome: SecretOutcome }> => Effect.gen(function* () {
  const secretId = randomUUID();
  const answer = yield* Deferred.make<string | null>();
  const at = Date.now();
  pending.set(secretId, {
    runKey: null,
    answer,
    question: request.question,
    external: {
      id: secretId, prompt: request.prompt, caller: request.caller, at, expiresAt: at + SECRET_REQUEST_TIMEOUT_MS,
      ...(request.command ? { command: request.command } : {}),
      ...(request.question ? { question: request.question } : {}),
    },
  });
  yield* notifyClients;
  const value = yield* Effect.raceAll([
    Deferred.await(answer),
    aborted(signal).pipe(Effect.as(null)),
    Effect.sleep(SECRET_REQUEST_TIMEOUT).pipe(Effect.as(null)),
  ]).pipe(Effect.ensuring(Effect.sync(() => pending.delete(secretId)).pipe(Effect.zipRight(notifyClients))));
  const outcome: SecretOutcome = value !== null ? 'submitted'
    : (yield* Deferred.isDone(answer)) ? 'cancelled' : 'expired';
  return { value, outcome };
});
