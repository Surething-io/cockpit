import { describe, it, expect } from 'vitest';
import { Effect, Either, Fiber, TestClock, TestContext } from 'effect';
import { startRun, markRunIdle, getRunSnapshot } from './sessionRunHub';
import { awaitSecret, answerSecret, awaitExternalSecret, listExternalSecrets } from './secretRequests';

type Frame = { type?: string; subtype?: string; secretId?: string; prompt?: string; command?: string; outcome?: string };
const frames = (key: string, subtype: string) =>
  (getRunSnapshot(key)?.events ?? []).filter((e): e is Frame => (e as Frame).subtype === subtype);

/** Start a request in the background and wait until its card is on the run stream. */
const ask = (key: string, signal?: AbortSignal) => Effect.gen(function* () {
  const fiber = yield* Effect.fork(awaitSecret(key, { prompt: 'sudo password for build-host', command: "ssh build-host 'sudo -S true'" }, signal));
  while (frames(key, 'secret_request').length === 0) yield* Effect.yieldNow();
  return { fiber, secretId: frames(key, 'secret_request').at(-1)!.secretId! };
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(Effect.provide(TestContext.TestContext)));

describe('secret requests', () => {
  it('hands the submitted value to the waiting request and never puts it on the run stream', async () => {
    startRun('SECRET-OK', '/cwd');
    const result = await run(Effect.gen(function* () {
      const { fiber, secretId } = yield* ask('SECRET-OK');
      expect(yield* answerSecret(secretId, 'hunter2')).toBe(true);
      return yield* Fiber.join(fiber);
    }));
    expect(result).toEqual({ value: 'hunter2', outcome: 'submitted' });
    expect(frames('SECRET-OK', 'secret_request')[0]).toMatchObject({ prompt: 'sudo password for build-host', command: "ssh build-host 'sudo -S true'" });
    expect(frames('SECRET-OK', 'secret_resolved')[0]).toMatchObject({ outcome: 'submitted' });
    expect(JSON.stringify(getRunSnapshot('SECRET-OK')?.events)).not.toContain('hunter2');
    markRunIdle('SECRET-OK');
  });

  it('answers once: a second answer finds nothing waiting', async () => {
    startRun('SECRET-ONCE', '/cwd');
    await run(Effect.gen(function* () {
      const { fiber, secretId } = yield* ask('SECRET-ONCE');
      yield* answerSecret(secretId, 'first');
      yield* Fiber.join(fiber);
      expect(yield* answerSecret(secretId, 'second')).toBe(false);
    }));
    markRunIdle('SECRET-ONCE');
  });

  it('returns null when the user declines', async () => {
    startRun('SECRET-NO', '/cwd');
    const result = await run(Effect.gen(function* () {
      const { fiber, secretId } = yield* ask('SECRET-NO');
      yield* answerSecret(secretId, null);
      return yield* Fiber.join(fiber);
    }));
    expect(result).toEqual({ value: null, outcome: 'cancelled' });
    markRunIdle('SECRET-NO');
  });

  it('withdraws the request when its run ends, when the caller disconnects, and after the timeout', async () => {
    startRun('SECRET-END', '/cwd');
    const ended = await run(Effect.gen(function* () {
      const { fiber } = yield* ask('SECRET-END');
      markRunIdle('SECRET-END');
      yield* TestClock.adjust('2 seconds');
      return yield* Fiber.join(fiber);
    }));
    expect(ended).toEqual({ value: null, outcome: 'expired' });

    startRun('SECRET-ABORT', '/cwd');
    const controller = new AbortController();
    const aborted = await run(Effect.gen(function* () {
      const { fiber } = yield* ask('SECRET-ABORT', controller.signal);
      controller.abort();
      return yield* Fiber.join(fiber);
    }));
    expect(aborted).toEqual({ value: null, outcome: 'expired' });
    markRunIdle('SECRET-ABORT');

    startRun('SECRET-TIMEOUT', '/cwd');
    const timedOut = await run(Effect.gen(function* () {
      const { fiber } = yield* ask('SECRET-TIMEOUT');
      yield* TestClock.adjust('11 minutes');
      return yield* Fiber.join(fiber);
    }));
    expect(timedOut).toEqual({ value: null, outcome: 'expired' });
    expect(frames('SECRET-TIMEOUT', 'secret_resolved')[0]).toMatchObject({ outcome: 'expired' });
    markRunIdle('SECRET-TIMEOUT');
  });

  it('refuses a run id with no live run', async () => {
    const result = await run(Effect.either(awaitSecret('NO-SUCH-RUN', { prompt: 'x' })));
    expect(Either.isLeft(result)).toBe(true);
  });

  describe('outside a run: a board card', () => {
    /** Collect what global-state clients are sent while `body` runs. */
    const withClients = async <A>(body: (sent: string[]) => Promise<A>) => {
      const shared = globalThis as unknown as { __cockpitGlobalStateClients?: Set<{ readyState: number; send: (d: string) => void }> };
      const sent: string[] = [];
      const client = { readyState: 1, send: (d: string) => { sent.push(d); } };
      const set = shared.__cockpitGlobalStateClients ?? (shared.__cockpitGlobalStateClients = new Set());
      set.add(client);
      try { return await body(sent); } finally { set.delete(client); }
    };
    const askExternal = (signal?: AbortSignal) => Effect.gen(function* () {
      const fiber = yield* Effect.fork(awaitExternalSecret({ prompt: 'deploy token', command: 'deploy.sh', caller: 'codex' }, signal));
      while (listExternalSecrets().length === 0) yield* Effect.yieldNow();
      return { fiber, card: listExternalSecrets()[0] };
    });

    it('lists the card with its caller, nudges every client, and hands over the value', async () => {
      await withClients(async (sent) => {
        const result = await run(Effect.gen(function* () {
          const { fiber, card } = yield* askExternal();
          expect(card).toMatchObject({ prompt: 'deploy token', command: 'deploy.sh', caller: 'codex' });
          expect(card.expiresAt - card.at).toBe(10 * 60_000);
          expect(yield* answerSecret(card.id, 's3cret')).toBe(true);
          return yield* Fiber.join(fiber);
        }));
        expect(result).toEqual({ value: 's3cret', outcome: 'submitted' });
        expect(listExternalSecrets()).toEqual([]);
        // Asked and settled: two nudges, and never the value.
        expect(sent.filter((m) => m.includes('secret-requests-changed'))).toHaveLength(2);
        expect(sent.join('')).not.toContain('s3cret');
      });
    });

    it('is withdrawn when declined, when the caller goes away, and after the timeout', async () => {
      const declined = await run(Effect.gen(function* () {
        const { fiber, card } = yield* askExternal();
        yield* answerSecret(card.id, null);
        return yield* Fiber.join(fiber);
      }));
      expect(declined).toEqual({ value: null, outcome: 'cancelled' });

      const ac = new AbortController();
      const gone = await run(Effect.gen(function* () {
        const { fiber } = yield* askExternal(ac.signal);
        ac.abort();
        return yield* Fiber.join(fiber);
      }));
      expect(gone.value).toBeNull();

      const expired = await run(Effect.gen(function* () {
        const { fiber } = yield* askExternal();
        yield* TestClock.adjust('11 minutes');
        return yield* Fiber.join(fiber);
      }));
      expect(expired).toEqual({ value: null, outcome: 'expired' });
      expect(listExternalSecrets()).toEqual([]);
    });
  });
});
