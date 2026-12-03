/**
 * The per-project update owner's state machine, as pure functions.
 *
 * `getCodeIndex` (codeIndex.ts) is the async shell: it scans, builds, awaits
 * and publishes. Every decision about ORDER is made here instead, from a
 * plain record plus the facts the shell observed:
 *   - which content version a build serves (`ticketFor`),
 *   - whether a finished build may still publish (`buildSuperseded`),
 *   - whether a waiter takes a result or goes round again (`waiterVerdict`),
 *   - whose failure is reported (`failureReportable`),
 *   - when a released owner is dropped (`dropAfterSettle`),
 *   - whether the published revision is still current (`publishedIsCurrent`).
 * Nothing here awaits, reads a clock or touches a Map, so every interleaving
 * can be replayed as a list of events (indexLifecycle.test.ts).
 *
 * `ownsProject` arguments carry the one fact a record cannot know about
 * itself: whether the shell still holds THIS owner for the project.
 */

export interface OwnerState {
  /** Bumped by every watcher event and explicit rebuild: the content version
   *  a query issued now must see. */
  readonly version: number;
  /** The version the last published revision was scanned at. */
  readonly publishedVersion: number;
  /** Bumped by release and explicit rebuild: a build started in an older
   *  generation may not publish. */
  readonly generation: number;
  /** An explicit rebuild is queued and no build has claimed it yet. */
  readonly force: boolean;
  /** Released (evicted / invalidated) while a build was still running; the
   *  owner is kept only until that build settles, unless a query revives it. */
  readonly retired: boolean;
  /** Generation the most recently claimed build started in. */
  readonly runningGeneration?: number;
}

/** What a build was started for, fixed when it is claimed. */
export interface BuildTicket {
  readonly generation: number;
  readonly version: number;
  readonly force: boolean;
}

export type OwnerEvent =
  | { type: 'dirty' }
  | { type: 'rebuildRequested' }
  | { type: 'claimed' }
  | { type: 'published'; ticket: BuildTicket }
  | { type: 'released' }
  | { type: 'revived' };

/** How many times one query may wait on builds it did not start before giving up. */
export const MAX_WAITS = 3;

export const initialOwner: OwnerState = {
  version: 0,
  publishedVersion: -1,
  generation: 0,
  force: false,
  retired: false,
};

export function reduceOwner(s: OwnerState, e: OwnerEvent): OwnerState {
  switch (e.type) {
    case 'dirty':
      return { ...s, version: s.version + 1 };
    case 'rebuildRequested':
      // A new generation supersedes whatever is reading the old workspace.
      return { ...s, generation: s.generation + 1, version: s.version + 1, force: true };
    case 'claimed':
      return { ...s, force: false, runningGeneration: s.generation };
    case 'published':
      return { ...s, publishedVersion: e.ticket.version };
    case 'released':
      return { ...s, generation: s.generation + 1, retired: true };
    case 'revived':
      return { ...s, retired: false };
  }
}

/** The ticket a build claimed in state `s` runs under. Read it BEFORE
 *  reducing `claimed`, which consumes the queued `force`. */
export function ticketFor(s: OwnerState): BuildTicket {
  return { generation: s.generation, version: s.version, force: s.force };
}

/** A finished build may publish only while its owner is still the project's
 *  and no release or explicit rebuild happened since it was claimed. */
export function buildSuperseded(s: OwnerState, ticket: BuildTicket, ownsProject: boolean): boolean {
  return !ownsProject || s.generation !== ticket.generation;
}

/** Only the current build owner reports diagnostics: a superseded task must
 *  not overwrite a rebuild's state or resurrect an evicted project. A rebuild
 *  queued since the claim needs no check of its own: requesting it advanced
 *  the generation (see "owner invariants" in indexLifecycle.test.ts). */
export function failureReportable(s: OwnerState, ticket: BuildTicket, ownsProject: boolean): boolean {
  return ownsProject && s.generation === ticket.generation;
}

/** A released owner leaves once its last build settles — unless a query
 *  revived it meanwhile, or an explicit rebuild is still queued on it. The
 *  queued-rebuild case is NOT covered by any generation check: the rebuild's
 *  caller is waiting on this owner and will claim its next build through it,
 *  so dropping it would supersede that build before it starts. */
export function dropAfterSettle(s: OwnerState, ownsProject: boolean): boolean {
  return s.retired && !s.force && ownsProject;
}

/** No watcher event or explicit rebuild arrived since the last publish, so
 *  the published revision may stand in for the current one. */
export function publishedIsCurrent(s: OwnerState): boolean {
  return s.version === s.publishedVersion;
}

/** A snapshot taken mid-Git-operation is served only to an explicit rebuild,
 *  which asked to inspect the conflict. */
export function busyRefused(explicit: boolean, busy: boolean): boolean {
  return !explicit && busy;
}

export interface WaitOutcome {
  /** `runningGeneration` read before the wait began. */
  seenGeneration: number | undefined;
  /** The version this query must see (`version` when it was issued). */
  requiredVersion: number;
  /** The awaited build rejected. */
  failed: boolean;
  /** The awaited build returned a snapshot taken mid-Git-operation. */
  busy: boolean;
  /** This query is an explicit rebuild. */
  explicit: boolean;
  /** The awaited build's result is the revision now cached for the project. */
  isCachedRevision: boolean;
}

export type WaitVerdict = 'retry' | 'fail' | 'busy' | 'serve';

/** What a query does after waiting on a build it did not start. `s` is the
 *  owner's state AFTER the wait. */
export function waiterVerdict(s: OwnerState, w: WaitOutcome): WaitVerdict {
  // A release or explicit rebuild since the awaited build was claimed
  // supersedes it. (A rebuild still queued is one of these: requesting it
  // advanced the generation — see "owner invariants" in the tests.)
  if (w.seenGeneration !== s.generation) return 'retry';
  if (w.failed) return 'fail';
  if (busyRefused(w.explicit, w.busy)) return 'busy';
  if (s.publishedVersion >= w.requiredVersion && w.isCachedRevision) return 'serve';
  return 'retry';
}
