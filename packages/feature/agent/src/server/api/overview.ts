/**
 * GET /api/overview
 *
 * `cockpit overview` (PDR-0004): what is going on and what needs the user, across
 * every project — open requests (secret, ask), sessions, scheduled tasks. (The CLI adds the
 * terminals, whose list lives in the custom server.) Most urgent first; reading
 * it marks nothing as read.
 *
 * A session is listed while it runs, while it is unread, or when it closed on
 * something the user has to answer within the last day, even if they have seen
 * it. Its state comes from the end of its transcript only (DelegationService
 * .outcome): transcripts run to hundreds of megabytes.
 */
import { basename } from 'path';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { DelegationService, type SessionOutcome, type WaitingFor } from '@cockpit/effect-services';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { GLOBAL_STATE_FILE } from '@cockpit/shared-utils';
import { buildSessionLink } from '@cockpit/shared-utils/sessionLink';
import { getTasksEff } from '../../effect/scheduledTasksApi';
import type { GlobalSessionInfo } from '../../shared/sessionDto';
import type { ScheduledTask } from '../scheduledTasks';
import { listExternalSecrets, listRunSecrets } from '../secretRequests';
import { getRunInfo } from '../sessionRunHub';
import { FULL_SNAPSHOT_LIMIT, getGlobalSessionsSnapshot } from '../state/globalState';
import { taskLink } from '../taskLink';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;

/** In the order they are listed. */
const KINDS = ['waiting', 'failed', 'task-failed', 'finished', 'stopped', 'unknown', 'running', 'task'] as const;
type Kind = (typeof KINDS)[number];

export interface OverviewItem {
  kind: Kind;
  /** For `waiting`: what for. */
  waitingFor?: WaitingFor | 'secret' | 'ask';
  sessionId?: string;
  taskId?: string;
  /** The open request (secret, ask) this waits on. */
  requestId?: string;
  caller?: string;
  title: string;
  engine?: string;
  cwd?: string;
  /** When it last moved; for `task`, when it fires next. */
  at: number;
  /** Sessions: the user has not looked since it ended. */
  unread?: boolean;
  /** Sessions: its closing words. Open requests: what is asked. */
  ending?: string | null;
  link?: string;
}

/** What a session that is not running counts as, or null when it needs no mention. */
export function sessionKind(outcome: SessionOutcome | null, unread: boolean): Kind | null {
  if (outcome?.status === 'running') return 'running';
  if (outcome?.waitingFor) return 'waiting';
  if (!unread) return null;
  if (!outcome) return 'unknown';
  return outcome.status === 'done' ? 'finished' : outcome.status === 'failed' ? 'failed' : 'stopped';
}

export function taskItem(task: ScheduledTask, now: number): OverviewItem | null {
  const failed = !!task.lastResult && task.lastResult !== 'success' && !!task.unread;
  const due = !task.paused && !task.completed && task.nextFireTime <= now + DAY_MS;
  if (!failed && !due) return null;
  return {
    kind: failed ? 'task-failed' : 'task',
    taskId: task.id, title: task.taskFile ? basename(task.taskFile) : task.message, cwd: task.cwd,
    at: failed ? task.lastFiredAt ?? task.nextFireTime : task.nextFireTime,
    ...(failed ? { ending: task.lastResult } : {}),
    link: taskLink(task),
  };
}

const sessionItem = (s: GlobalSessionInfo, secrets: ReadonlyMap<string, { id: string; prompt: string; question: boolean }>): Effect.Effect<OverviewItem | null, never, DelegationService> =>
  Effect.gen(function* () {
    const unread = s.status === 'unread';
    const base = { sessionId: s.sessionId, title: s.title ?? '', engine: s.engine ?? 'claude', cwd: s.cwd, at: s.lastActive, link: buildSessionLink(s.cwd, s.sessionId) };
    const secret = secrets.get(s.sessionId);
    if (secret) return { kind: 'waiting', waitingFor: secret.question ? 'ask' : 'secret', ...base, requestId: secret.id, ending: secret.prompt };
    if (s.status === 'loading') return { kind: 'running', ...base };
    const delegation = yield* DelegationService;
    // One unreadable transcript must not cost the user the rest of the overview.
    const outcome = yield* delegation.outcome(s.cwd, s.sessionId).pipe(Effect.catchAll((error) =>
      Effect.logWarning('Cannot read how a session ended', { sessionId: s.sessionId, error }).pipe(Effect.as(null))));
    const kind = sessionKind(outcome, unread);
    if (!kind) return null;
    if (kind === 'running') return { kind, ...base };
    return { kind, ...(outcome?.waitingFor ? { waitingFor: outcome.waitingFor } : {}), ...base, unread, ending: outcome?.ending ?? null };
  });

/** Every item, in listing order. */
export const overviewItems = Effect.gen(function* () {
  const now = Date.now();
  const recent = yield* Effect.tryPromise({
    try: () => getGlobalSessionsSnapshot(FULL_SNAPSHOT_LIMIT),
    catch: (cause) => new FSError({ path: GLOBAL_STATE_FILE, op: 'read', cause }),
  });
  const secrets = new Map(listRunSecrets().map((r) => [getRunInfo(r.runKey)?.sessionId ?? r.runKey, r]));
  const sessions = yield* Effect.forEach(
    recent.filter((s) => s.status !== 'normal' || s.lastActive >= now - DAY_MS),
    (s) => sessionItem(s, secrets),
    { concurrency: 4 },
  );
  const tasks = yield* getTasksEff;
  const items: OverviewItem[] = [
    ...listExternalSecrets().map((r): OverviewItem => ({ kind: 'waiting', waitingFor: r.question ? 'ask' : 'secret', requestId: r.id, caller: r.caller, title: r.prompt, at: r.at, ending: r.command ?? null })),
    ...sessions.filter((i) => i !== null),
    ...tasks.map((t) => taskItem(t, now)).filter((i) => i !== null),
  ];
  // An open request expires in minutes; then what is unread; then the newest. Tasks: the next one first.
  const urgency = (i: OverviewItem) => (i.waitingFor === 'secret' || i.waitingFor === 'ask' ? 0 : i.unread ? 1 : 2);
  items.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || urgency(a) - urgency(b)
    || (a.kind === 'task' ? a.at - b.at : b.at - a.at));
  return items;
});

export const GET = handler(() => overviewItems.pipe(Effect.map((items) => ok({ items }))));
