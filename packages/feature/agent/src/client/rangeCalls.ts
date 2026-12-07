/**
 * One list of a turn's snapshot commits, from the two reads that report them.
 *
 * The diff viewer asks for the commit list and for the per-call diffs
 * separately; they return in either order, and either may run before a
 * fire-and-forget snapshot has landed. Taking one read wholesale — "use the
 * commit list once it is here" — let an early, empty list hide a call the
 * diff read had already found, and with it that call's baseline-shift
 * verdict. So the result is the UNION by call key: the commit list's entry
 * where both have one (it carries more), the other read's otherwise.
 */

/** What the merge needs from a call. */
export interface RangeCallLike {
  readonly key: string;
  readonly hash?: string;
  readonly parent?: string | null;
  /** Commit time, epoch seconds — informational, never used to order. */
  readonly timestamp?: number;
  readonly declared?: ReadonlyArray<string>;
  readonly command?: string;
  readonly shift?: boolean | null;
}

/**
 * Union by key, in the server's order; `fromCommits` wins where both have a
 * call. Never re-sorted by time: the server lists the chain in ancestry
 * order, and a clock set back between snapshots would put a later shift
 * before the work it came after. Both reads list the same chain, and the
 * later one has seen at least what the earlier one did (snapshots only get
 * added), so the fuller read gives the order and the other's extras go in
 * right after their predecessor there.
 */
export function mergeRangeCalls<T extends RangeCallLike>(
  fromCommits: ReadonlyArray<T> | undefined,
  fromDiffs: ReadonlyArray<T>,
): T[] {
  const commits = fromCommits ?? [];
  const diffs = fromDiffs.filter((c) => c.hash);
  const winner = new Map(commits.map((c) => [c.key, c]));
  const [base, other] = commits.length >= diffs.length ? [commits, diffs] : [diffs, commits];
  const out = base.map((c) => winner.get(c.key) ?? c);
  let anchor = -1;
  for (const c of other) {
    const at = out.findIndex((x) => x.key === c.key);
    if (at >= 0) { anchor = at; continue; }
    out.splice(anchor + 1, 0, winner.get(c.key) ?? c);
    anchor += 1;
  }
  return out;
}
