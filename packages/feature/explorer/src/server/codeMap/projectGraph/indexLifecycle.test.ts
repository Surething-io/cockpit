import { describe, expect, it } from 'vitest';
import {
  buildSuperseded,
  dropAfterSettle,
  failureReportable,
  initialOwner,
  publishedIsCurrent,
  reduceOwner,
  ticketFor,
  waiterVerdict,
  type OwnerEvent,
  type OwnerState,
  type WaitOutcome,
} from './indexLifecycle';

const replay = (events: OwnerEvent[], from: OwnerState = initialOwner): OwnerState =>
  events.reduce(reduceOwner, from);

/** Claim a build in `s`: the ticket it runs under, and the state after. */
function claim(s: OwnerState) {
  const ticket = ticketFor(s);
  return { ticket, state: reduceOwner(s, { type: 'claimed' }) };
}

const waited = (over: Partial<WaitOutcome>): WaitOutcome => ({
  seenGeneration: 0, requiredVersion: 0, failed: false, busy: false, explicit: false, isCachedRevision: true, ...over,
});

describe('index owner reducer', () => {
  it('never mutates the state it is given', () => {
    const s = Object.freeze({ ...initialOwner });
    for (const e of [{ type: 'dirty' }, { type: 'rebuildRequested' }, { type: 'claimed' }, { type: 'released' }, { type: 'revived' }] as OwnerEvent[]) {
      expect(() => reduceOwner(s, e)).not.toThrow();
    }
    expect(s).toEqual(initialOwner);
  });

  it('publishes the version a build was claimed at, not the latest one', () => {
    const { ticket, state } = claim(initialOwner);
    const later = replay([{ type: 'dirty' }, { type: 'dirty' }], state);
    const published = reduceOwner(later, { type: 'published', ticket });
    expect(published.publishedVersion).toBe(0);
    expect(publishedIsCurrent(published)).toBe(false);
    expect(publishedIsCurrent(reduceOwner(state, { type: 'published', ticket }))).toBe(true);
  });

  it('lets a build publish across watcher events but not across a release or explicit rebuild', () => {
    const { ticket, state } = claim(initialOwner);
    expect(buildSuperseded(replay([{ type: 'dirty' }], state), ticket, true)).toBe(false);
    expect(buildSuperseded(replay([{ type: 'released' }], state), ticket, true)).toBe(true);
    expect(buildSuperseded(replay([{ type: 'rebuildRequested' }], state), ticket, true)).toBe(true);
    expect(buildSuperseded(state, ticket, false)).toBe(true);
  });

  it('hands a queued explicit rebuild to exactly one build', () => {
    const queued = replay([{ type: 'rebuildRequested' }]);
    const first = claim(queued);
    expect(first.ticket.force).toBe(true);
    expect(claim(first.state).ticket.force).toBe(false);
  });

  it('reports a failure only from the current, unsuperseded build', () => {
    const { ticket, state } = claim(initialOwner);
    expect(failureReportable(state, ticket, true)).toBe(true);
    expect(failureReportable(state, ticket, false)).toBe(false);
    expect(failureReportable(replay([{ type: 'released' }], state), ticket, true)).toBe(false);
    // An explicit rebuild queued behind the failure owns the diagnostics now.
    expect(failureReportable(replay([{ type: 'rebuildRequested' }], state), ticket, true)).toBe(false);
  });

  it('drops a released owner after its build settles unless revived or a rebuild is queued', () => {
    const { state } = claim(initialOwner);
    const released = replay([{ type: 'released' }], state);
    expect(dropAfterSettle(released, true)).toBe(true);
    expect(dropAfterSettle(released, false)).toBe(false);
    expect(dropAfterSettle(replay([{ type: 'revived' }], released), true)).toBe(false);
    expect(dropAfterSettle(replay([{ type: 'rebuildRequested' }], released), true)).toBe(false);
    expect(dropAfterSettle(state, true)).toBe(false);
  });
});

describe('waiter verdict', () => {
  // A waiter saw build #0 running; `after` is the owner's state when it wakes.
  const running = claim(initialOwner);
  const done = reduceOwner(running.state, { type: 'published', ticket: running.ticket });

  it('serves a published result that covers the version it needs', () => {
    expect(waiterVerdict(done, waited({}))).toBe('serve');
  });

  it('goes round again when events arrived after the awaited build was claimed', () => {
    const behind = reduceOwner(done, { type: 'dirty' });
    expect(waiterVerdict(behind, waited({ requiredVersion: behind.version }))).toBe('retry');
  });

  it('goes round again when the awaited result is no longer the cached revision', () => {
    expect(waiterVerdict(done, waited({ isCachedRevision: false }))).toBe('retry');
  });

  it('retries instead of failing when the failed build was superseded', () => {
    const superseded = replay([{ type: 'released' }, { type: 'revived' }], running.state);
    expect(waiterVerdict(superseded, waited({ failed: true }))).toBe('retry');
    const forced = reduceOwner(running.state, { type: 'rebuildRequested' });
    expect(waiterVerdict(forced, waited({ failed: true }))).toBe('retry');
  });

  it('shares the failure of a build that was not superseded', () => {
    expect(waiterVerdict(running.state, waited({ failed: true }))).toBe('fail');
  });

  it('refuses a mid-Git-operation snapshot to ordinary queries only', () => {
    expect(waiterVerdict(done, waited({ busy: true }))).toBe('busy');
    expect(waiterVerdict(done, waited({ busy: true, explicit: true }))).toBe('serve');
  });

});

describe('owner invariants', () => {
  const EVENTS: OwnerEvent['type'][] = ['dirty', 'rebuildRequested', 'claimed', 'published', 'released', 'revived'];
  // Deterministic LCG so a failure replays exactly.
  function* sequences(count: number, length: number): Generator<OwnerEvent['type'][]> {
    let seed = 42;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    for (let i = 0; i < count; i++) yield Array.from({ length }, () => EVENTS[next() % EVENTS.length]);
  }

  // Why `waiterVerdict` and `failureReportable` need no `force` check of their
  // own: only `rebuildRequested` sets force, and it always advances the
  // generation past the one the running build was claimed in. (`dropAfterSettle`
  // has no generation check, so it keeps its `force` check — see the
  // "queued when the project got released" test in indexUpdates.test.ts.)
  it('a queued rebuild always means the running build is from an older generation', () => {
    for (const seq of sequences(2_000, 12)) {
      let s = initialOwner;
      let ticket = ticketFor(s);
      for (const type of seq) {
        if (type === 'claimed') ticket = ticketFor(s);
        s = reduceOwner(s, type === 'published' ? { type, ticket } : { type } as OwnerEvent);
        if (s.force && s.runningGeneration !== undefined) expect(s.generation).not.toBe(s.runningGeneration);
      }
    }
  });
});
