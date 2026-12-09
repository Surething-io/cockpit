import { describe, expect, it } from 'vitest';
import { BLOCK_AFTER, failureKey, makeFailureLoopGuard, STOP_AFTER } from './piFailureLoopGuard';

const fail = (guard: ReturnType<typeof makeFailureLoopGuard>, text = 'Could not find the exact text in a.ts') => guard.onResult('edit', true, text);

describe('failure loop guard', () => {
  it('treats retries with different numbers or detail lines as the same failure', () => {
    expect(failureKey('bash', 'Error: line 12 failed\nmore')).toBe(failureKey('bash', 'Error: line 40 failed\nother'));
    expect(failureKey('bash', 'x')).not.toBe(failureKey('read', 'x'));
  });

  it(`refuses the call after ${BLOCK_AFTER} identical failures, then lets a changed course through`, () => {
    const guard = makeFailureLoopGuard();
    for (let i = 0; i < BLOCK_AFTER - 1; i++) { fail(guard); expect(guard.onCall()).toBeUndefined(); }
    fail(guard);
    const decision = guard.onCall();
    expect(decision).toMatchObject({ block: true });
    expect(decision?.terminate).toBeUndefined();
    expect(decision?.reason).toContain('Could not find the exact text');
    expect(guard.onCall()).toBeUndefined();
  });

  it('does not count failures that differ or are broken by a success', () => {
    const guard = makeFailureLoopGuard();
    fail(guard, 'a'); fail(guard, 'b'); fail(guard, 'a');
    expect(guard.onCall()).toBeUndefined();
    fail(guard); fail(guard); guard.onResult('read', false, 'ok'); fail(guard);
    expect(guard.onCall()).toBeUndefined();
  });

  it(`ends the run when the same failure is refused ${STOP_AFTER} times`, () => {
    const guard = makeFailureLoopGuard();
    let last;
    for (let round = 0; round < STOP_AFTER; round++) {
      for (let i = 0; i < BLOCK_AFTER; i++) fail(guard);
      last = guard.onCall();
    }
    expect(last).toMatchObject({ block: true, terminate: true });
    expect(guard.stoppedOn()).toContain('Could not find the exact text');
  });
});
