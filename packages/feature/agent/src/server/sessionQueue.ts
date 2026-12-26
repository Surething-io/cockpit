/**
 * sessionQueue — messages waiting for a session's current run to finish.
 *
 * Two ways to send while a run is live, and both stay:
 *  - inject (Enter): the message joins the CURRENT turn (sessionRunHub.injectRun);
 *  - queue (Cmd/Ctrl+Enter, a quick-instruction group's "run all"): the message waits
 *    here and starts the NEXT turn once this one has finished.
 *
 * The queue lives on the server, so it keeps draining with every tab closed and every
 * device sees the same one. It is process memory only: a server restart drops it, along
 * with the run it was waiting on.
 *
 * ## Contracts (each enforced in ONE place below)
 *
 * A. The server owns a sequence from the moment the person acts. A sequence started on an
 *    idle session arrives as ONE dispatch: the first message starts the run and the rest
 *    ride along as `followUps`. The orchestrator accepts or refuses that sequence WHOLE at
 *    its entry (parseIncomingMessages, before any lease is taken): it is attached in the
 *    same tick the run is registered (attachFollowUps), and a first turn that cannot start
 *    leaves the whole unsent sequence here, paused (holdSequence). Nothing waits in a browser.
 * A'. Stop pauses the queue whenever it lands — on a live run (its 'settled' outcome) and
 *    in the window where the next queued turn has been taken but not started yet (stopQueue
 *    pauses; the dispatch re-checks `shouldStart` right before the run is registered).
 * D. A queue is reachable by every key its session ever had. A rekey (provisional run id →
 *    session id, or an engine replacing its thread) moves the items AND records an alias
 *    that outlives the run, so a request or a window still holding the old key lands here;
 *    every view lists those aliases. A queue under a run id whose session never got an id
 *    (`sessionless`) has no session to resume: its head starts a NEW session and the rest
 *    moves after it, under the same alias rule (moveQueue).
 * B. The queue wakes whenever the session's writer lease is released, whoever held it — an
 *    engine run or a transcript edit ('lease-free'). WHETHER it may then go is decided by
 *    how the last run ended ('settled'): stopped, failed or a presented plan PAUSE it, and
 *    a paused queue moves only on Resume. A message queued "after the live run" that
 *    arrives once that run has already ended is judged by the same outcome.
 * C. Every change goes through `mutate`: it keeps the item ids unique, stamps a revision
 *    that only grows — across restarts too, so a restarted server's empty view replaces a
 *    window's stale one — and broadcasts. Message ids come from the client and are
 *    remembered server-wide, not per queue, so a retried request is a no-op whichever key it
 *    names and wherever the message has gone since: each message runs at most once.
 *
 * E. A message may have an owner (a scheduled task) that must know what became of it. The
 *    owner is asked right before the turn starts and may decline, and is told exactly once
 *    how the message left the queue: started, refused, or removed. A refused one is handed
 *    back to its owner instead of pausing the queue; everything else above applies to it
 *    unchanged, a pause included.
 *
 * Each item carries the full dispatch parameters captured when it was queued (engine,
 * model, effort, plan mode, …), so it runs exactly as it would have if sent by hand at
 * that moment.
 */
import { randomUUID } from 'crypto';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { getEngineSpec } from './engines/registry';
import type { DispatchOutcome, DispatchParams, EngineSpec, ImageData } from './engines/types';
import {
  addSessionLifecycleListener,
  getRunSessionId,
  getSettledRunOutcome,
  isSessionBusy,
  type RunSettled,
  type SessionLifecycleEvent,
} from './sessionRunHub';

export type QueuePauseReason = 'stopped' | 'error' | 'plan' | 'dispatch';

/** Turn parameters a queued message is dispatched with; never the per-turn identity fields. */
export type QueuedParams = Omit<DispatchParams, 'prompt' | 'sessionId' | 'runId' | 'inject' | 'images' | 'newSessionId' | 'followUps' | 'shouldStart'>;

/** How an owned message left the queue for good (contract E). */
export type QueueDeparture =
  | { type: 'started'; runKey: string; runId: string }
  | { type: 'refused'; error: string }
  | { type: 'removed' };

/** In-process follower of one message (contract E); never comes in over HTTP. */
export interface QueuedMessageOwner {
  /** Its turn is about to start; false drops the message. A throw refuses it. */
  claim(): Promise<boolean>;
  /** Claimed, but the session was taken or stopped first: it waits again. */
  requeued(): void;
  left(departure: QueueDeparture): void;
}

export interface QueuedMessage {
  id: string;
  text: string;
  images?: ImageData[];
  /** Engine spec name (`claude`, `codex`, …). */
  engine: string;
  params: QueuedParams;
  owner?: QueuedMessageOwner;
}

/** One message as a caller hands it in. `id` makes a retry idempotent; absent → server-made. */
export interface IncomingMessage {
  id?: string;
  text: string;
  images?: ImageData[];
  engine: string;
  params?: Record<string, unknown>;
  /** In-process callers only: parseIncomingMessages never sets it. */
  owner?: QueuedMessageOwner;
}

interface SessionQueue {
  cwd: string;
  items: QueuedMessage[];
  paused?: { reason: QueuePauseReason; error?: string };
  /** A dispatch is in flight: the head item has been taken but the run has not started. */
  dispatching: boolean;
  /** The id of that message while it is in flight. */
  starting?: string;
  revision: number;
  /** Keyed by a run id whose session has no id yet: the head starts a new session. */
  sessionless?: boolean;
}

/** What clients see: images reduced to a count, params left out. */
export interface QueueView {
  sessionId: string;
  /** Earlier keys of this session (contract D): a window still holding one adopts this view. */
  aliases: string[];
  cwd: string;
  /** Grows with every change, across restarts too; a client keeps the newest view it has seen. */
  revision: number;
  items: Array<{ id: string; text: string; imageCount: number; engine: string }>;
  paused: { reason: QueuePauseReason; error?: string } | null;
}

type Dispatcher = (spec: EngineSpec, body: DispatchParams) => Promise<DispatchOutcome>;

const MAX_SEEN_IDS = 2_000;
const MAX_ALIASES = 2_000;

const g = globalThis as unknown as {
  __cockpitSessionQueues?: Map<string, SessionQueue>;
  __cockpitSessionQueueSeen?: Set<string>;
  __cockpitSessionQueueAliases?: Map<string, string>;
  __cockpitSessionQueueRevision?: number;
  __cockpitSessionQueueDispatcher?: Dispatcher;
  __cockpitSessionQueueSubscribed?: boolean;
};
// Never pruned: an emptied queue keeps its revision, so a client that saw it non-empty
// accepts the empty view. One small object per session that ever queued.
const queues: Map<string, SessionQueue> = g.__cockpitSessionQueues ?? (g.__cockpitSessionQueues = new Map());
/** Every message id ever accepted, newest last (contract C) — server-wide, never per queue. */
const seen: Set<string> = g.__cockpitSessionQueueSeen ?? (g.__cockpitSessionQueueSeen = new Set());
/** Old key → the key its session moved to (contract D). Kept after the run is gone. */
const aliases: Map<string, string> = g.__cockpitSessionQueueAliases ?? (g.__cockpitSessionQueueAliases = new Map());

/**
 * The orchestrator registers its dispatch here when it loads (it imports this module, so
 * this module cannot import it back). Pinned to globalThis like the queues themselves.
 */
export function setQueueDispatcher(dispatcher: Dispatcher): void {
  g.__cockpitSessionQueueDispatcher = dispatcher;
}

/**
 * Wall-clock based, in microseconds: strictly increasing within one process, and still
 * larger after a restart than anything the last process handed out — it would have had to
 * make over a thousand changes per millisecond to run ahead of the clock.
 */
function nextRevision(): number {
  const next = Math.max(Date.now() * 1000, (g.__cockpitSessionQueueRevision ?? 0) + 1);
  g.__cockpitSessionQueueRevision = next;
  return next;
}

/** The key a session's queue lives under now, following its rekeys (contract D). */
function resolveKey(key: string): string {
  let current = key;
  for (let hops = 0; aliases.has(current) && hops < 64; hops++) current = aliases.get(current)!;
  return current;
}

function aliasesOf(key: string): string[] {
  return [...aliases.keys()].filter((from) => from !== key && resolveKey(from) === key);
}

/** The view of exactly `key` (no alias resolution). */
export function getQueueView(key: string): QueueView {
  const q = queues.get(key);
  return {
    sessionId: key,
    aliases: aliasesOf(key),
    cwd: q?.cwd ?? '',
    // A queue this process never had is reported as of now: a window holding a view from
    // before a restart must take this one (contract C).
    revision: q?.revision ?? nextRevision(),
    items: (q?.items ?? []).map((item) => ({
      id: item.id, text: item.text, imageCount: item.images?.length ?? 0, engine: item.engine,
    })),
    paused: q?.paused ?? null,
  };
}

/** The view of the queue `key` reaches — by any key its session ever had (contract D). */
export function viewQueue(key: string): QueueView {
  return getQueueView(queueKeyFor(key));
}

export interface QueuedPlace {
  /** From 1; 0 while its turn is being started. */
  position: number;
  /** Why the queue holds, when it does: nothing in it is sent until the person resumes it. */
  paused: QueuePauseReason | null;
}

/** Where the message `id` waits in the queue `key` reaches; null when it is not (or no longer) there. */
export function queuedPlace(key: string, id: string): QueuedPlace | null {
  const q = queues.get(queueKeyFor(key));
  if (!q) return null;
  const position = q.starting === id ? 0 : q.items.findIndex((item) => item.id === id) + 1;
  return q.starting === id || position > 0 ? { position, paused: q.paused?.reason ?? null } : null;
}

/** Every non-empty queue, for a client that (re)connects. */
export function listQueueViews(): QueueView[] {
  return [...queues.keys()].map(getQueueView).filter((view) => view.items.length > 0);
}

/** Push the queue to every window over the always-on global-state socket. */
function broadcast(key: string): void {
  broadcastToGlobalState({ type: 'session-queue', data: getQueueView(key) });
}

/**
 * The ONE way a queue changes (contract C). `change` edits the queue in place; afterwards
 * the ids are made unique again (first occurrence wins), an empty queue drops its pause,
 * the revision grows and every window is told.
 */
function mutate(key: string, cwd: string | null, change: (q: SessionQueue) => void): QueueView {
  let q = queues.get(key);
  if (!q) {
    q = { cwd: cwd ?? '', items: [], dispatching: false, revision: 0 };
    queues.set(key, q);
  }
  if (cwd) q.cwd = cwd;
  change(q);
  const ids = new Set<string>();
  q.items = q.items.filter((item) => !ids.has(item.id) && ids.add(item.id));
  if (q.items.length === 0 && !q.dispatching) q.paused = undefined;
  q.revision = nextRevision();
  broadcast(key);
  return getQueueView(key);
}

function remember(id: string): void {
  seen.add(id);
  if (seen.size > MAX_SEEN_IDS) seen.delete(seen.values().next().value as string);
}

/**
 * Untrusted message list → IncomingMessage[], or the reason it is not one. The one parser
 * for every way messages come in: the queue route and the follow-ups of a dispatch.
 */
export function parseIncomingMessages(raw: unknown): IncomingMessage[] | string {
  if (!Array.isArray(raw)) return 'messages must be an array';
  const out: IncomingMessage[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') return 'each message must be an object';
    const m = item as Record<string, unknown>;
    if (typeof m.text !== 'string' || typeof m.engine !== 'string' || !m.engine) return 'each message needs text and engine';
    if (m.id !== undefined && typeof m.id !== 'string') return 'message id must be a string';
    if (m.params !== undefined && (typeof m.params !== 'object' || m.params === null || Array.isArray(m.params))) return 'params must be an object';
    if (m.images !== undefined && (!Array.isArray(m.images) || !m.images.every(isImage))) return 'images must be base64 images';
    out.push({
      text: m.text,
      engine: m.engine,
      ...(m.id ? { id: m.id as string } : {}),
      ...(Array.isArray(m.images) && m.images.length ? { images: m.images as ImageData[] } : {}),
      ...(m.params ? { params: m.params as Record<string, unknown> } : {}),
    });
  }
  return out;
}

function isImage(raw: unknown): boolean {
  const image = raw as Record<string, unknown> | null;
  return !!image && typeof image === 'object' && typeof image.data === 'string' && typeof image.media_type === 'string';
}

/** Fields that belong to one turn, never to a queued template. */
function templateParams(params: Record<string, unknown>): QueuedParams {
  const { prompt: _p, sessionId: _s, runId: _r, inject: _i, images: _im, newSessionId: _n, followUps: _f, shouldStart: _ss, ...rest } = params;
  return rest as QueuedParams;
}

/** Append, skipping blanks and any id ever accepted anywhere (a retry). */
function append(q: SessionQueue, messages: IncomingMessage[]): void {
  for (const message of messages) {
    const text = message.text.trim();
    if (!text && !message.images?.length) continue;
    const id = message.id || randomUUID();
    if (seen.has(id)) continue;
    remember(id);
    q.items.push({
      id,
      text,
      ...(message.images?.length ? { images: message.images } : {}),
      engine: message.engine,
      params: templateParams(message.params ?? {}),
      ...(message.owner ? { owner: message.owner } : {}),
    });
  }
}

/**
 * The queue a key belongs to: follow the session's recorded rekeys, then an existing queue
 * under that key, else the live run's real session id.
 */
function queueKeyFor(key: string): string {
  const resolved = resolveKey(key);
  if (queues.get(resolved)?.items.length) return resolved;
  return resolveKey(getRunSessionId(resolved) ?? resolved);
}

function pauseReasonOf(outcome: RunSettled): QueuePauseReason | null {
  if (outcome.stopped) return 'stopped';
  if (outcome.status === 'error') return 'error';
  if (outcome.presentedPlan) return 'plan';
  return null;
}

/**
 * Contract A: a run that was started together with its follow-ups. Called by the
 * orchestrator right after the run is registered, in the same tick — so the run cannot
 * settle before its follow-ups are here, whatever happens to the page that sent them.
 */
export function attachFollowUps(runKey: string, cwd: string, messages: IncomingMessage[], opts: { sessionless: boolean }): void {
  if (messages.length === 0) return;
  ensureSubscribed();
  mutate(runKey, cwd, (q) => {
    append(q, messages);
    if (opts.sessionless) q.sessionless = true;
  });
}

/**
 * Contract A: a sequence whose first turn could not start (preflight refused, session busy,
 * stopped before it started). The whole unsent sequence stays here, paused for the person.
 */
export function holdSequence(key: string, cwd: string, messages: IncomingMessage[], error: string, opts: { sessionless: boolean }): void {
  if (messages.length === 0) return;
  ensureSubscribed();
  mutate(queueKeyFor(key), cwd, (q) => {
    append(q, messages);
    if (opts.sessionless && q.items.length > 0) q.sessionless = true;
    if (q.items.length > 0) q.paused ??= { reason: 'dispatch', error };
  });
}

/**
 * Contract A': Stop pauses the queue of `key`, including while its next turn is being
 * started (the dispatch re-checks before it registers the run). Returns whether there was
 * a queue to pause.
 */
export function stopQueue(key: string): boolean {
  const resolved = queueKeyFor(key);
  const q = queues.get(resolved);
  if (!q || (q.items.length === 0 && !q.dispatching)) return false;
  mutate(resolved, null, (it) => { it.paused = { reason: 'stopped' }; });
  return true;
}

export interface EnqueueInput {
  /** Any key of the session: its id, or the live run's provisional id. */
  key: string;
  cwd: string;
  messages: IncomingMessage[];
  /** Queued while a run was live: if that run has already ended, its outcome decides. */
  afterLiveRun?: boolean;
}

/** Append messages; starts the head at once when the session is idle and not paused. */
export function enqueue(input: EnqueueInput): QueueView {
  ensureSubscribed();
  const key = queueKeyFor(input.key);
  let view = mutate(key, input.cwd, (q) => {
    append(q, input.messages);
    if (!input.afterLiveRun || q.paused || isSessionBusy(key)) return;
    // Contract B: the run this was queued behind ended before the request arrived.
    const outcome = getSettledRunOutcome(input.key) ?? getSettledRunOutcome(key);
    const reason = outcome && pauseReasonOf(outcome);
    if (reason && q.items.length > 0) q.paused = { reason };
  });
  if (!queues.get(key)?.paused) void dispatchNext(key);
  view = getQueueView(key);
  return view;
}

function onLifecycle(event: SessionLifecycleEvent): void {
  switch (event.type) {
    case 'rekey':
      // The session moved (its provisional key gained its id, or the engine replaced its
      // thread): the new key is a real session.
      moveQueue(event.from, event.to, { sessionless: false });
      return;
    case 'settled': {
      const key = [event.sessionId, ...event.keys].find((k): k is string => !!k && !!queues.get(k)?.items.length);
      const reason = key ? pauseReasonOf(event) : null;
      if (key && reason) mutate(key, null, (q) => { q.paused = { reason }; });
      return;
    }
    case 'lease-free':
      for (const key of new Set(event.keys)) if (queues.get(key)?.items.length) void dispatchNext(key);
      return;
  }
}

/**
 * Contract D: every later request under `from` lands on `to`, and what waits under `from`
 * goes there. `sessionless` says whether `to` is still a run id without a session.
 */
function moveQueue(from: string, to: string, opts: { sessionless: boolean }): void {
  if (from === to) return;
  aliases.set(from, to);
  if (aliases.size > MAX_ALIASES) aliases.delete(aliases.keys().next().value as string);
  const source = queues.get(from);
  if (!source || source.items.length === 0) return;
  const moved = source.items;
  const paused = source.paused;
  mutate(from, null, (q) => { q.items = []; q.sessionless = undefined; });
  mutate(to, source.cwd, (q) => {
    q.items.push(...moved); // ids are unique server-wide; mutate keeps them so
    q.paused ??= paused;
    q.sessionless = opts.sessionless || undefined;
  });
}

function ensureSubscribed(): void {
  if (g.__cockpitSessionQueueSubscribed) return;
  g.__cockpitSessionQueueSubscribed = true;
  addSessionLifecycleListener(onLifecycle);
}

/**
 * Start the head item if the session can take a turn now. Safe to call at any time:
 * a paused, empty, busy or already-dispatching queue is left alone, and the next
 * lease release calls it again.
 */
export async function dispatchNext(key: string): Promise<void> {
  const q = queues.get(key);
  if (!q || q.paused || q.dispatching || q.items.length === 0) return;
  if (isSessionBusy(key)) return;
  const head = q.items[0];
  const spec = getEngineSpec(head.engine);
  const dispatcher = g.__cockpitSessionQueueDispatcher;
  if (!spec || !dispatcher) {
    mutate(key, null, (it) => {
      it.paused = { reason: 'dispatch', error: spec ? 'dispatcher not ready' : `unknown engine: ${head.engine}` };
    });
    return;
  }
  mutate(key, null, (it) => { it.items.shift(); it.dispatching = true; it.starting = head.id; });
  // No session yet (contract D): the head starts a new one instead of resuming `key`.
  const fresh = !!q.sessionless;
  const runId = randomUUID();
  let outcome: DispatchOutcome;
  try {
    if (head.owner && !(await head.owner.claim())) {
      mutate(key, null, (it) => { it.dispatching = false; it.starting = undefined; });
      head.owner.left({ type: 'removed' });
      void dispatchNext(key);
      return;
    }
    outcome = await dispatcher(spec, {
      ...head.params,
      engine: head.engine,
      prompt: head.text,
      ...(head.images?.length ? { images: head.images } : {}),
      ...(fresh ? {} : { sessionId: key }),
      cwd: q.cwd,
      runId,
      // Contract A': a Stop that landed while this turn was being prepared wins.
      shouldStart: () => !queues.get(key)?.paused,
    });
  } catch (error) {
    outcome = { ok: false, status: 500, error: error instanceof Error ? error.message : String(error) };
  }
  if (outcome.ok) head.owner?.left({ type: 'started', runKey: outcome.runKey, runId });
  if (outcome.ok && fresh) {
    // The rest follows the new session: under its run key now, its session id once revealed
    // (which may already have happened — follow the alias).
    mutate(key, null, (it) => { it.dispatching = false; it.starting = undefined; });
    moveQueue(key, resolveKey(outcome.runKey), { sessionless: !outcome.sessionId && resolveKey(outcome.runKey) === outcome.runKey });
    void dispatchNext(resolveKey(outcome.runKey)); // as below: the turn may already be over
    return;
  }
  // Contract E: a refusal that is not about the session being taken or stopped goes back to
  // the owner. 409 is always one of those two, even if the session is free again by now.
  const { owner } = head;
  const refused = !!owner && !outcome.ok && outcome.status !== 409 && !q.paused;
  mutate(key, null, (it) => {
    it.dispatching = false;
    it.starting = undefined;
    if (outcome.ok || refused) return;
    // Never lose the message. Someone else started a turn in the meantime (a hand-typed
    // send, a scheduled task): keep waiting, that run's lease release retries. Anything
    // else needs the person.
    it.items.unshift(head);
    if (!owner && !it.paused && !isSessionBusy(key)) it.paused = { reason: 'dispatch', error: outcome.error };
  });
  if (outcome.ok) {
    // Contract B: a turn that ended before `dispatching` was cleared freed the lease while
    // this queue could not react to it. A no-op when the turn is still running.
    void dispatchNext(key);
    return;
  }
  if (!owner) return;
  if (refused) owner.left({ type: 'refused', error: outcome.error });
  else owner.requeued();
  void dispatchNext(key);
}

export type QueueEdit =
  | { action: 'remove'; id: string }
  | { action: 'update'; id: string; text: string }
  | { action: 'reorder'; ids: string[] }
  | { action: 'resume' }
  | { action: 'clear' };

/**
 * Parse an edit from untrusted input: every action with exactly the fields it needs, of
 * the right type. Returns a reason string when it is not one.
 */
export function parseQueueEdit(raw: unknown): QueueEdit | string {
  if (!raw || typeof raw !== 'object') return 'edit must be an object';
  const edit = raw as Record<string, unknown>;
  switch (edit.action) {
    case 'remove':
      return typeof edit.id === 'string' && edit.id ? { action: 'remove', id: edit.id } : 'remove needs id';
    case 'update':
      return typeof edit.id === 'string' && edit.id && typeof edit.text === 'string'
        ? { action: 'update', id: edit.id, text: edit.text } : 'update needs id and text';
    case 'reorder':
      return Array.isArray(edit.ids) && edit.ids.every((id) => typeof id === 'string')
        ? { action: 'reorder', ids: edit.ids as string[] } : 'reorder needs ids';
    case 'resume':
    case 'clear':
      return { action: edit.action };
    default:
      return 'unknown action';
  }
}

/** Apply one edit; returns null when the target item is gone (already sent or removed). */
export function editQueue(rawKey: string, edit: QueueEdit): QueueView | null {
  const key = queueKeyFor(rawKey);
  const q = queues.get(key);
  const hasItem = (id: string) => !!q?.items.some((item) => item.id === id);
  if ((edit.action === 'remove' || edit.action === 'update') && !hasItem(edit.id)) return null;
  if (!q) return getQueueView(key);
  const owned = q.items.filter((item) => item.owner);
  const view = mutate(key, null, (it) => {
    switch (edit.action) {
      case 'remove':
        it.items = it.items.filter((item) => item.id !== edit.id);
        break;
      case 'update': {
        const item = it.items.find((candidate) => candidate.id === edit.id)!;
        const text = edit.text.trim();
        if (!text && !item.images?.length) it.items = it.items.filter((candidate) => candidate !== item);
        else item.text = text;
        break;
      }
      case 'reorder': {
        // A permutation of what is there: listed ids first (unknown ones ignored), then
        // everything not listed — queued meanwhile by another window — in its current
        // order. An id listed twice is collapsed by mutate, the one place ids are kept unique.
        const byId = new Map(it.items.map((item) => [item.id, item]));
        const listed = edit.ids.map((id) => byId.get(id)).filter((item): item is QueuedMessage => !!item);
        const listedSet = new Set(listed);
        it.items = [...listed, ...it.items.filter((item) => !listedSet.has(item))];
        break;
      }
      case 'resume':
        it.paused = undefined;
        break;
      case 'clear':
        it.items = [];
        it.paused = undefined;
        break;
    }
  });
  // Contract E: an edit is the only way a waiting message leaves without being dispatched.
  for (const item of owned) if (!q.items.includes(item)) item.owner!.left({ type: 'removed' });
  if (edit.action === 'resume') void dispatchNext(key);
  return view;
}

/** Test seam: forget every queue. */
export function resetQueuesForTest(): void {
  queues.clear();
  seen.clear();
  aliases.clear();
}

/** Test seam: what a server restart leaves — nothing, not even the revision counter. */
export function restartForTest(): void {
  resetQueuesForTest();
  g.__cockpitSessionQueueRevision = 0;
}
