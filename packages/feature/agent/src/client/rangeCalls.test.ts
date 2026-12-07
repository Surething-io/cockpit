/**
 * The viewer learns which snapshot commits exist from two independent reads
 * (the commit list and the per-call diffs) that may return in either order,
 * each possibly before a fire-and-forget snapshot has landed. Contract: the
 * merged list holds every commit EITHER read has seen — no read, however
 * early or empty, may hide what the other one brought (a stale empty commit
 * list used to drop the baseline-shift verdict of a call that had landed).
 */
import { describe, it, expect } from 'vitest';
import { mergeRangeCalls, type RangeCallLike } from './rangeCalls';

const call = (key: string, timestamp: number, extra: Partial<RangeCallLike> = {}): RangeCallLike => ({
  key, hash: `h-${key}`, parent: null, timestamp, ...extra,
});

describe('mergeRangeCalls', () => {
  it('keeps a call only the later read has seen (review r5 #2)', () => {
    const early: RangeCallLike[] = [];
    const late = [call('rg', 10, { shift: true })];
    expect(mergeRangeCalls(early, late)).toEqual(late);
  });

  it('prefers the commit list\'s entry for a call both reads have', () => {
    const fromCommits = [call('a', 1, { declared: ['x.ts'], shift: false })];
    const fromDiffs = [call('a', 1, { shift: null })];
    expect(mergeRangeCalls(fromCommits, fromDiffs)).toEqual(fromCommits);
  });

  it('interleaves the union in the server\'s order, whichever read each came from', () => {
    // Both reads list the same chain in the same order; each saw a part.
    const merged = mergeRangeCalls([call('b', 2), call('d', 4)], [call('a', 1), call('b', 2), call('c', 3), call('d', 4)]);
    expect(merged.map((c) => c.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps the server\'s ancestry order when commit times run backwards (review r7 #1)', () => {
    // Clock set back between snapshots: authored(t10) → shift(t30) →
    // authored(t20). Re-sorting by time would move the shift to the end, and
    // the cut would then drop it from the tail instead of starting after it.
    const order = [call('a1', 10), call('shift', 30, { shift: true }), call('a2', 20)];
    expect(mergeRangeCalls(order, order).map((c) => c.key)).toEqual(['a1', 'shift', 'a2']);
    expect(mergeRangeCalls(undefined, order).map((c) => c.key)).toEqual(['a1', 'shift', 'a2']);
    expect(mergeRangeCalls([order[0], order[2]], order).map((c) => c.key)).toEqual(['a1', 'shift', 'a2']);
  });

  it('works before the commit list has arrived at all', () => {
    expect(mergeRangeCalls(undefined, [call('a', 1)]).map((c) => c.key)).toEqual(['a']);
  });

  it('holds every key either read has seen, in chain order, whenever one read covers the other', () => {
    // Reads of a growing chain: the later read has seen at least what the
    // earlier one did. Every subsequence pair where one contains the other,
    // in both roles.
    const all = [call('a', 4), call('b', 3), call('c', 2), call('d', 1)]; // times deliberately reversed
    for (let m1 = 0; m1 < 16; m1++) {
      for (let m2 = 0; m2 < 16; m2++) {
        if ((m1 & m2) !== m1 && (m1 & m2) !== m2) continue;
        const r1 = all.filter((_, i) => (m1 >> i) & 1);
        const r2 = all.filter((_, i) => (m2 >> i) & 1);
        const keys = new Set([...r1, ...r2].map((c) => c.key));
        expect(mergeRangeCalls(r1, r2).map((c) => c.key)).toEqual(all.filter((c) => keys.has(c.key)).map((c) => c.key));
      }
    }
  });
});
