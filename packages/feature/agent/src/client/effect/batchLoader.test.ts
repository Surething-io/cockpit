import { describe, expect, it } from 'vitest';
import { Effect, Fiber } from 'effect';
import { AppError } from '@cockpit/effect-core';
import { createBatchLoader } from './batchLoader';

type Key = { group: string; id: string };

function harness(fail = false, maxBatch?: number) {
  const calls: Key[][] = [];
  const load = createBatchLoader<Key, string>({
    group: (k) => k.group,
    id: (k) => k.id,
    maxBatch,
    load: (keys) => {
      calls.push(keys);
      return fail
        ? Effect.fail(new AppError({ message: 'boom' }))
        : Effect.succeed(new Map(keys.filter((k) => k.id !== 'missing').map((k) => [k.id, `${k.group}:${k.id}`])));
    },
  });
  return { calls, load };
}

describe('createBatchLoader', () => {
  it('turns N lookups issued together into one request per group', async () => {
    const { calls, load } = harness();
    const out = await Effect.runPromise(Effect.all([
      load({ group: 'a', id: '1' }), load({ group: 'a', id: '2' }), load({ group: 'b', id: '3' }), load({ group: 'a', id: '4' }),
    ], { concurrency: 'unbounded' }));
    expect(out).toEqual(['a:1', 'a:2', 'b:3', 'a:4']);
    expect(calls.map((c) => c.map((k) => k.id))).toEqual([['1', '2', '4'], ['3']]);
  });

  it('asks for a repeated key once and answers every caller', async () => {
    const { calls, load } = harness();
    const out = await Effect.runPromise(Effect.all([load({ group: 'a', id: '1' }), load({ group: 'a', id: '1' })], { concurrency: 'unbounded' }));
    expect(out).toEqual(['a:1', 'a:1']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(1);
  });

  it('answers undefined for a key the batch did not return', async () => {
    const { load } = harness();
    expect(await Effect.runPromise(load({ group: 'a', id: 'missing' }))).toBeUndefined();
  });

  it('fails every caller of a failed batch', async () => {
    const { load } = harness(true);
    const out = await Effect.runPromise(Effect.all([load({ group: 'a', id: '1' }), load({ group: 'a', id: '2' })], { concurrency: 'unbounded', mode: 'either' }));
    expect(out.every((r) => r._tag === 'Left')).toBe(true);
  });

  it('splits an oversized group into chunks', async () => {
    const { calls, load } = harness(false, 2);
    await Effect.runPromise(Effect.all(['1', '2', '3', '4', '5'].map((id) => load({ group: 'a', id })), { concurrency: 'unbounded' }));
    expect(calls.map((c) => c.length)).toEqual([2, 2, 1]);
  });

  it('lets one caller be interrupted without affecting the others', async () => {
    const { load } = harness();
    const result = await Effect.runPromise(Effect.gen(function* () {
      const dropped = yield* Effect.fork(load({ group: 'a', id: '1' }));
      const kept = yield* Effect.fork(load({ group: 'a', id: '2' }));
      yield* Fiber.interrupt(dropped);
      return yield* Fiber.join(kept);
    }));
    expect(result).toBe('a:2');
  });

  it('starts a fresh batch for lookups issued after the previous one went out', async () => {
    const { calls, load } = harness();
    await Effect.runPromise(load({ group: 'a', id: '1' }));
    await Effect.runPromise(load({ group: 'a', id: '1' }));
    expect(calls).toHaveLength(2);
  });

  it('aborts a batch in flight once every caller of it has gone', async () => {
    let aborted = 0;
    let started = 0;
    const load = createBatchLoader<Key, string>({
      group: (k) => k.group, id: (k) => k.id,
      load: () => Effect.async<ReadonlyMap<string, string>, AppError>(() => {
        started++;
        return Effect.sync(() => { aborted++; });
      }),
    });
    await Effect.runPromise(Effect.gen(function* () {
      const a = yield* Effect.fork(load({ group: 'a', id: '1' }));
      const b = yield* Effect.fork(load({ group: 'a', id: '2' }));
      yield* Effect.sleep('10 millis');
      yield* Fiber.interrupt(a);
      yield* Effect.sleep('1 millis');
      if (aborted !== 0) throw new Error('aborted while a caller still waited');
      yield* Fiber.interrupt(b);
      yield* Effect.sleep('1 millis');
    }));
    expect(started).toBe(1);
    expect(aborted).toBe(1);
  });

  it('issues the batch within the same task — no timer between ask and request', async () => {
    const { calls, load } = harness();
    const fiber = Effect.runFork(Effect.all([load({ group: 'a', id: '1' }), load({ group: 'a', id: '2' })], { concurrency: 'unbounded' }));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    await Effect.runPromise(Fiber.join(fiber));
  });
});
