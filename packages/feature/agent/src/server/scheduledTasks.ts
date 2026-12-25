import { grokSessionPath } from '../effect/grokSessionLive';
import { agySessionPath } from '../effect/agySessionLive';
import { parseCron, validTaskCron } from '../shared/taskSchedule';
import { supportsIndependentTask } from '../shared/independentTask';
import { canPauseOrResume } from '../shared/taskLifecycle';
import { findPiSession } from "../effect/piSessionLive";
import { existsSync } from 'fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { carrySessionNoHistory, setSessionNoHistory } from './sessionNoHistory';
import {
  SCHEDULED_TASKS_FILE, readJsonFile, readJsonFileForUpdate, writeJsonFile, mutateJsonFile, withFileLock,
  getSessionFilePath,
  getClaudeSessionPath, isPiEngine, normalizeCodexSessionId,
} from '@cockpit/shared-utils';
import { redactSecrets } from '@cockpit/shared-utils/redactSecrets';
import { readSessionModel } from './engines/sessionModel';
import { updateGlobalState } from './state/globalState';
import { findCodexSession } from '../effect/transcriptIndexLive';
import { isRunActive, getRunRecoveries, getRunSnapshot, getRunSessionId, requestStop } from './sessionRunHub';
import { editQueue, enqueue, type QueueDeparture } from './sessionQueue';
import { dispatchChat } from './engines/orchestrator';
import { getEngineSpec } from './engines/registry';
import { DateTime, Effect, Option } from 'effect';
import i18n from '@cockpit/shared-i18n';
import { AgentError, ValidationError, type AgentProvider } from '@cockpit/effect-core';
import { AppRuntime } from '@cockpit/effect-runtime/server';

// ============================================
// Types
// ============================================

/** Engines sendChatMessageEff can dispatch; the API validates against the same list. */
export const SCHEDULABLE_ENGINES = ['claude', 'ollama', 'codex', 'kimi', 'deepseek', 'glm', 'ark', 'bailian', 'grok', 'agy'];

export interface ScheduledTask {
  id: string;
  cwd: string;
  tabId: string;
  sessionId: string;       // chat session id
  engine?: string;         // ChatEngine at creation; absent = 'claude' (pre-persistence tasks)
  model?: string;          // the model picked at creation; used until the session records its own
  language?: string;       // UI language snapshot at creation; picks the taskFile prompt wording
  message: string;         // mutually exclusive with taskFile — exactly one is set
  taskFile?: string;       // absolute path to a file describing the task; referenced, never inlined
  type: 'once' | 'interval' | 'cron';
  delayMinutes?: number;   // type=once
  intervalMinutes?: number; // type=interval
  activeFrom?: string;     // type=interval active time range start, "09:00"
  activeTo?: string;       // type=interval active time range end, "18:00"
  startAt?: number;        // type=interval first fire (ms); runs stay on startAt + k * interval
  cron?: string;           // type=cron, e.g. "0 9 * * *"
  timeZone?: string;       // cron wall clock (IANA); omitted = server local time
  nextFireTime: number;    // timestamp ms
  paused: boolean;
  completed?: boolean;     // type=once: set when its scheduled run is claimed
  unread?: boolean;
  lastFiredAt?: number;
  // interrupted: process died mid-run; missed: due (or still queued) when the server was down;
  // cancelled: its queued message was removed before it ran
  lastResult?: 'success' | 'error' | 'interrupted' | 'missed' | 'cancelled';
  lastError?: string;      // why lastResult is 'error'
  firingSince?: number;    // set while a run is in flight (claimed on disk before sending); names the claim
  queuedSince?: number;    // set with firingSince while that run still waits in its session's queue
  consecutiveFailures?: number; // resets on success; recurring tasks auto-pause at the threshold
  createdAt: number;
  sortIndex?: number;
}

/** Recurring tasks auto-pause after this many consecutive failures (circuit breaker). */
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * How long a single scheduled run may stay active before it is stopped and recorded as a
 * failure. It is a runaway guard, not a latency budget: research-style tasks (multi-source
 * scans, nested sub-agents) legitimately run well past half an hour, and cutting one short
 * loses the whole turn's work. Kept generous for that reason — the deadline exists so a
 * wedged run cannot hold the reentrancy guard and block every later round forever.
 */
const RUN_DEADLINE_MS = 60 * 60 * 1000;

/**
 * How late a `once` task may still be fired after the moment it was due.
 *
 * Timers are plain setTimeout and do not survive the process, so a `once` task whose
 * moment passes while cockpit is down has no timer to resume. Within this window the
 * user's intent is still current ("in 10 minutes" during a restart), so the task runs
 * a little late rather than not at all; past it, running would act on a stale intent.
 */
const MISSED_ONCE_GRACE_MS = 60 * 60 * 1000;

/**
 * The prompt a task actually dispatches.
 *
 * A taskFile task REFERENCES the file and lets the agent read it — the content is
 * never inlined. That is the whole point of the field: edits to the file take effect
 * on the next fire instead of being frozen at creation time, and the stored task stays
 * small no matter how long the document grows.
 *
 * The wording mirrors resolveCommandPrompt's skill reference list (see
 * server/lib/slashCommands.ts) so the agent gets a phrasing it already handles — an
 * explicit "read this first" beats "do what X says", which models will sometimes
 * answer from the filename alone without ever opening the file.
 *
 * The language is taken from the task, NOT from the i18n singleton's current
 * language: this runs on a background timer where "the current UI language" is
 * whatever the last request happened to set, which would make one task dispatch
 * different wording at different times. Passing `lng` explicitly reads the chosen
 * bundle without mutating the singleton.
 */
export function buildTaskPrompt(
  task: Pick<ScheduledTask, 'message' | 'taskFile' | 'language'>,
): string {
  if (!task.taskFile) return task.message;
  const header = i18n.t('scheduledTasks.taskFilePromptHeader', {
    lng: task.language || 'en',
  });
  return `${header}\n- ${task.taskFile}`;
}

/**
 * Calculate the next fire time for a cron expression.
 */
export function getNextCronTime(cronExpr: string, after: Date = new Date(), timeZone?: string): number {
  const fields = parseCron(cronExpr);
  if (!fields) return 0;
  const { minutes, hours, doms, months, dows } = fields; // dows: 0=Sunday

  // Walk the task's calendar using UTC accessors on wall-clock fields. Only
  // resolve matches to instants, so sparse schedules need few zone lookups.
  const zone = timeZone ? Option.getOrUndefined(DateTime.zoneMakeNamed(timeZone)) : DateTime.zoneMakeLocal();
  if (!zone) return 0;
  const wall = DateTime.toDate(DateTime.unsafeMakeZoned(after, { timeZone: zone }));
  wall.setUTCSeconds(0, 0);
  wall.setUTCMinutes(wall.getUTCMinutes() + 1);
  // Matching both a date and a weekday can take multiple years (e.g. a leap day).
  const limit = wall.getTime() + 28 * 366 * 86400000;
  while (wall.getTime() < limit) {
    if (!months.includes(wall.getUTCMonth() + 1) || !doms.includes(wall.getUTCDate()) || !dows.includes(wall.getUTCDay())) {
      wall.setUTCHours(24, 0);
      continue;
    }
    if (!hours.includes(wall.getUTCHours())) {
      wall.setUTCMinutes(60);
      continue;
    }
    if (minutes.includes(wall.getUTCMinutes())) {
      // Choose the first occurrence of a repeated minute. A missing minute
      // normalizes to a different wall time, so skip it instead of firing late.
      const match = DateTime.unsafeMakeZoned(wall, {
        timeZone: zone, adjustForTimeZone: true, disambiguation: 'earlier',
      });
      if (match.epochMillis > after.getTime() && DateTime.toDate(match).getTime() === wall.getTime()) {
        return match.epochMillis;
      }
    }
    wall.setUTCMinutes(wall.getUTCMinutes() + 1);
  }
  return 0; // No matching calendar date. Never dispatch on an arbitrary fallback day.
}

// ============================================
// Send Chat Message — unified loopback-HTTP execution (#10 ws-converge)
// ============================================

type RunTrigger = 'due' | 'trigger';

/** How one claimed run ended. */
export interface TaskRunOutcome {
  result: 'success' | 'error' | 'cancelled';
  error?: string;
}

/** The queue message of a claimed run: derived, so any later request can find it. */
const queueMessageId = (task: ScheduledTask) => `task:${task.id}:${task.firingSince ?? randomUUID()}`;

/**
 * The session is taken: wait in its own queue (sessionQueue.ts, contract E), where the user
 * sees the message and can edit, move or remove it. Resolves once it has left the queue.
 *
 * Called after a dispatch was refused as busy, not after a separate check: enqueue itself
 * starts the message if the session is free by now, so no gap is left in between.
 */
async function waitInSessionQueue(
  task: ScheduledTask,
  trigger: RunTrigger,
  message: { text: string; engine: string; params: Record<string, unknown> },
): Promise<QueueDeparture> {
  const claim = task.firingSince;
  // Requested before the message is in the queue: file changes apply in order, so this one
  // is ahead of the claim() of a message that can start at once.
  const recorded = scheduledTaskManager.markQueued(task.id, claim, trigger);
  const departure = new Promise<QueueDeparture>((resolve) => {
    enqueue({
      key: task.sessionId,
      cwd: task.cwd,
      afterLiveRun: true,
      messages: [{
        ...message,
        id: queueMessageId(task),
        owner: {
          claim: async () => {
            const current = await scheduledTaskManager.startQueuedRun(task.id, claim, trigger);
            if (current?.taskFile && !existsSync(current.taskFile)) throw new Error(`task file not found: ${current.taskFile}`);
            return current !== null;
          },
          requeued: () => {
            scheduledTaskManager.markQueued(task.id, claim, trigger).catch((error) => {
              console.error(`[ScheduledTask] Cannot record that ${task.id} is queued again:`, error);
            });
          },
          left: resolve,
        },
      }],
    });
  });
  await recorded;
  return departure;
}

/** Why a run failed, in the engine's own words (already scrubbed by the orchestrator). */
function runError(events: unknown[]): string | undefined {
  const errors = events.filter((e) => (e as { type?: string } | null)?.type === 'error');
  const error = (errors.pop() as { error?: unknown } | undefined)?.error;
  return typeof error === 'string' && error ? error : undefined;
}

/**
 * The state of the turn `runId` under `key`. A session's key is reused by its next turn, and
 * the queue starts that one the moment this one ends, so the key alone would report the
 * wrong turn. A turn that has a successor is over, and a failed one stays among the
 * recoveries for a grace window (sessionRunHub) far longer than the poll below.
 */
function turnState(key: string, runId: string): { status: 'running' | 'idle' | 'error'; error?: string } {
  const snap = getRunSnapshot(key);
  if (snap?.runId && snap.runId !== runId) {
    const failed = getRunRecoveries(key).find((run) => run.runId === runId);
    return failed ? { status: 'error', error: runError(failed.events) } : { status: 'idle' };
  }
  if (isRunActive(key)) return { status: 'running' };
  // null = the run isn't in the registry: never started or evicted before we read it
  // (impossible inside the 60s grace, since the poll exits within 500ms of markRunIdle).
  // Treat as failure — fail closed, not a silent success.
  if (!snap || snap.status === 'error') return { status: 'error', error: snap ? runError(snap.events) : undefined };
  return { status: 'idle' };
}

/**
 * Bind a task to the session id its run revealed, and persist it immediately.
 *
 * `key` stays valid across the rekey: rekeyRun ADDS the real session id as an alias
 * without dropping the provisional runId, so reading by the original key keeps working
 * both while the run is live and through the post-run grace window.
 *
 * @returns true once the id is known — the caller polls until then.
 */
async function rebindTaskSession(task: ScheduledTask, key: string): Promise<boolean> {
  const newSessionId = getRunSessionId(key);
  if (!newSessionId) return false; // engine has not announced it yet
  if (newSessionId === task.sessionId) return true; // nothing to move
  console.warn(`[ScheduledTask] task ${task.id}: rebound session ${task.sessionId} → ${newSessionId}`);
  // The toggle is keyed by session id; the new session keeps the task's setting.
  await carrySessionNoHistory(task.cwd, task.sessionId, newSessionId);
  task.sessionId = newSessionId;
  await scheduledTaskManager.persistSessionRebind(task.id, newSessionId);
  return true;
}

/**
 * Single execution path for ALL engines (claude / codex / grok / ollama /
 * kimi / deepseek / glm). Since #10 ws-converge every engine's /api/chat[/<engine>] route only STARTS a
 * detached run and returns its runKey as JSON (no SSE to drain); the route owns session
 * persistence, 'loading'/'unread' global state, the run registry and the 409 concurrent-run
 * guard. We POST to start the run, then poll the registry until it leaves "running".
 *
 * claude used to bypass the route with a direct SDK query(), which left it OUT of
 * the run registry — so the 409 guard couldn't see them and two writers could corrupt the
 * jsonl. Routing them through /api/chat closes that hole and makes scheduled claude runs
 * stream live to viewers like every other engine. The route covers everything the old
 * direct path did (resume, cwd, bypassPermissions, settingSources, the 1-compaction
 * retry) and additionally expands slash commands.
 *
 * Scheduled tasks always resume an existing session, so the runKey is the task's sessionId.
 */
const dispatchEngineMessageEff = (
  task: ScheduledTask,
  engine: string,
  startFresh: boolean,
  trigger: RunTrigger,
): Effect.Effect<TaskRunOutcome, AgentError> =>
  Effect.tryPromise({
    try: async () => {
      const spec = getEngineSpec(engine);
      if (!spec) {
        throw new Error(`no engine spec for ${engine}`);
      }
      // In-process dispatch — backend triggers backend directly via the orchestrator. No HTTP
      // loopback, so scheduled tasks need no port and can't mis-target a sibling dev/prod
      // instance. The run registers in sessionRunHub and streams to viewers via
      // /ws/session-stream exactly like an interactive request.
      const noHistory = await readSessionNoHistory(task, engine);
      const model = await taskRunModel(task, engine);
      const prompt = buildTaskPrompt(task);
      const params = { ...(model && { model }), ...(noHistory && { noHistory: true }) };
      let runId: string = randomUUID();
      const outcome = await dispatchChat(spec, {
        prompt,
        runId,
        // Omit sessionId to start a brand-new session when the resume target is gone;
        // the engine generates a fresh id (captured below via getRunSessionId).
        ...(startFresh ? {} : { sessionId: task.sessionId }),
        cwd: task.cwd,
        engine,
        ...params,
      });
      let key: string;
      if (outcome.ok) {
        key = outcome.runKey;
      } else if (outcome.status === 409 && !startFresh) {
        // 409 = the session is taken (the guard fired): this run waits for its turn.
        const departure = await waitInSessionQueue(task, trigger, { text: prompt, engine, params });
        if (departure.type === 'removed') return { result: 'cancelled' as const };
        if (departure.type === 'refused') throw new Error(`${engine} dispatch rejected: ${departure.error}`);
        ({ runKey: key, runId } = departure);
      } else {
        throw new Error(`${engine} dispatch rejected (${outcome.status}): ${outcome.error}`);
      }
      // Fresh session: bind as soon as the engine reveals its real id (ctx.rekey →
      // rekeyRun, seconds into the run), not when the turn ends. The end of the run is up
      // to RUN_DEADLINE_MS away, and for that whole window the task points at a session
      // that no longer exists: the panel opens an empty transcript while the real one
      // streams under another id, a crash or restart mid-run loses the id for good, and an
      // outcome-gated rebind skipped it entirely on timeout/error — so the next round
      // started yet another from-scratch session against the same dead id. Self-
      // reinforcing, since a from-scratch run carries no context and is the one most
      // likely to hit the deadline again.
      //
      // Persisting is part of binding (see persistSessionRebind): the run's settle patch
      // does not carry the session id, so without it the new id would never reach disk.
      let rebound = !startFresh; // a plain resume already points at the right session
      // Counted from the start of the turn: waiting in the queue is not running.
      const deadline = Date.now() + RUN_DEADLINE_MS;
      let turn = turnState(key, runId);
      while (turn.status === 'running' && Date.now() < deadline) {
        if (!rebound) rebound = await rebindTaskSession(task, key);
        await new Promise((r) => setTimeout(r, 500));
        turn = turnState(key, runId);
      }
      // A run short enough to finish inside the first tick never got polled above; the
      // registry keeps the id readable through the post-run grace window.
      if (!rebound) await rebindTaskSession(task, key);
      // Map the run's TERMINAL state to a result instead of always reporting success — the
      // end of the poll alone would conflate idle/error/timeout.
      if (turn.status === 'running') {
        // Deadline hit while still running: abort the detached run instead of leaving a
        // zombie that keeps writing the jsonl and tripping the next round's 409 guard.
        requestStop(key);
        throw new Error(`${engine} run timed out after ${RUN_DEADLINE_MS / 60000}m (session ${task.sessionId})`);
      }
      if (turn.status === 'error') {
        throw new Error(turn.error ?? `${engine} run failed (session ${task.sessionId})`);
      }
      return { result: 'success' as const };
    },
    catch: (cause) =>
      new AgentError({
        provider: engine as AgentProvider,
        kind: 'unknown',
        cause,
      }),
  });

/** Per-session slice of the project state file the chat tabs persist (see /api/project-state). */
interface ProjectSessionState {
  noHistories?: Record<string, boolean>;
}

/**
 * The model a run uses, READ AT FIRE TIME: the session's own, as its chat tab
 * shows and persists it (engines/sessionModel.ts owns where that lives). The
 * session decides how its tasks run, so a model picked in the chat applies to
 * the next run. `task.model` only covers a session that has none recorded yet —
 * one of the task's own before anyone opened it, or a record from before this rule.
 */
export async function taskRunModel(task: ScheduledTask, engine: string): Promise<string | undefined> {
  return (await readSessionModel(engine, task.cwd, task.sessionId)) ?? (task.model || undefined);
}

/**
 * A file task's folder and its entry file's name within it — derived here, by the
 * platform's own path rules, and nowhere else: the board's Files tab, its "open
 * folder" button and /api/scheduled-tasks/files all take these. Splitting the
 * path on the client got Windows paths wrong.
 */
export function taskFolder(taskFile: string): { dir: string; entry: string } {
  return { dir: path.dirname(taskFile), entry: path.basename(taskFile) };
}

/**
 * "Independent task" (the noHistory toggle) for this session, READ AT FIRE TIME.
 *
 * It is a per-session UI preference, not a task field, so it is read at fire time rather
 * than snapshotted onto the task. Flipping the checkbox therefore takes effect on the next
 * fire instead of being frozen at task creation — and a task whose session has it on stops
 * replaying a transcript the user explicitly asked not to send.
 *
 * Only for engines that honor it (shared/independentTask.ts, the same list the composer
 * offers the toggle from).
 */
export async function readSessionNoHistory(
  task: ScheduledTask,
  engine: string,
): Promise<boolean> {
  if (!supportsIndependentTask(engine)) return false;
  const state = await readJsonFile<ProjectSessionState>(getSessionFilePath(task.cwd), {});
  return state.noHistories?.[task.sessionId] === true;
}


/**
 * Resume-target session file per engine (used for the pre-flight existence check).
 * Codex stores sessions outside the cwd-encoded layout, so its helper globs by
 * sessionId and returns null when not found.
 */
async function sessionPathFor(engine: string, task: ScheduledTask): Promise<string | null> {
  if (isPiEngine(engine)) return (await Effect.runPromise(findPiSession(task.cwd, task.sessionId)))?.path ?? null;
  if (engine === 'grok') return grokSessionPath(task.cwd, task.sessionId);
  if (engine === 'agy') return agySessionPath(task.cwd, task.sessionId);
  if (engine === 'codex') return (await findCodexSession(task.sessionId))?.path ?? null;
  return getClaudeSessionPath(task.cwd, task.sessionId);
}

/**
 * Engine dispatcher. Tasks without an engine field predate engine persistence
 * and are treated as 'claude' (their historical behavior).
 *
 * Pre-flight: the resume-target session file must exist, otherwise fail with
 * a semantic 'session-not-found' instead of the engine's opaque error.
 */
export const sendChatMessageEff = (task: ScheduledTask, trigger: RunTrigger = 'trigger'): Effect.Effect<TaskRunOutcome, never> =>
  Effect.gen(function* () {
    const engine = task.engine ?? 'claude';

    if (!SCHEDULABLE_ENGINES.includes(engine)) {
      return yield* Effect.fail(
        new AgentError({
          provider: 'claude',
          kind: 'unsupported-engine',
          cause: new Error(`scheduled tasks not supported for engine '${engine}' (task ${task.id})`),
        }),
      );
    }

    // Pre-flight the taskFile. Dispatching a reference to a file that no longer exists
    // burns a full turn and — worse — the agent replies normally ("that file is missing"),
    // so the run reports SUCCESS and the task shows green in the panel. Failing here is
    // what makes a moved/deleted task file visible as a red task.
    if (task.taskFile && !existsSync(task.taskFile)) {
      return yield* Effect.fail(
        new AgentError({
          provider: engine as AgentProvider,
          kind: 'unknown',
          cause: new Error(`task file not found: ${task.taskFile} (task ${task.id})`),
        }),
      );
    }

    // Resume target gone (cleared history, session-id rotation, retention pruning,
    // or a codex glob miss) → don't fail; start a FRESH session running the same
    // message and write the new session id back to the task (see dispatchEngineMessageEff).
    const sessionPath = yield* Effect.promise(() => sessionPathFor(engine, task));
    // Not while the session is running: a "No history context" turn has moved the file aside.
    const startFresh = (!sessionPath || !existsSync(sessionPath)) && !getRunSnapshot(task.sessionId)?.writerActive;
    if (startFresh) {
      console.warn(
        `[ScheduledTask] resume session missing (${sessionPath ?? `no session for ${task.sessionId}`}) for task ${task.id}, engine ${engine}; starting a fresh session`,
      );
    }

    return yield* dispatchEngineMessageEff(task, engine, startFresh, trigger);
  }).pipe(
    Effect.catchAll((err) =>
      Effect.gen(function* () {
        console.error(`[ScheduledTask] Failed to send message for task ${task.id}:`, err);
        // Even on failure, mark the task unread
        yield* Effect.tryPromise(() =>
          // Pass the engine here too: this branch also covers dispatch never
          // starting (bad engine, missing API key, missing task file), so the orchestrator
          // never got to record it.
          updateGlobalState(task.cwd, task.sessionId, 'unread', undefined, undefined, task.engine),
        ).pipe(Effect.orElse(() => Effect.void));
        const reason = err.cause instanceof Error ? err.cause.message : String(err.cause);
        return { result: 'error' as const, error: redactSecrets(reason).slice(0, 500) };
      })
    ),
  );

/**
 * Promise entry point that delegates to the Effect version internally,
 * so the manager's scheduling logic stays Promise/async.
 */
async function sendChatMessage(task: ScheduledTask, trigger: RunTrigger): Promise<TaskRunOutcome> {
  return AppRuntime.runPromise(sendChatMessageEff(task, trigger));
}

// ============================================
// Task lifecycle — one transition table (State, as data)
// ============================================

/**
 * Where a task is in its run lifecycle, derived from fields already on disk.
 * `firing` comes first: a run in flight stays in flight even if the user pauses
 * the task meanwhile (the pause applies once the run settles). `queued` is a claimed
 * run that has not started: it waits in its session's queue.
 */
export type TaskState = 'pending' | 'queued' | 'firing' | 'done' | 'interrupted' | 'paused';

/** Run-lifecycle events. Edits, pause and resume are plain field patches, not events. */
export type TaskEvent = 'due' | 'trigger' | 'queue' | 'start' | 'settle' | 'boot';

export function taskState(t: ScheduledTask): TaskState {
  if (t.firingSince) return t.queuedSince ? 'queued' : 'firing';
  if (t.paused) return 'paused';
  if (t.completed) return 'done';
  if (t.lastResult === 'interrupted') return 'interrupted';
  return 'pending';
}

/**
 * The only legal run-lifecycle moves. Anything not listed is rejected — notably a
 * second run while one is in flight, and a scheduled fire of a finished task.
 * `settle` lands on pending / done / paused depending on the task (see settleRun).
 */
export const TRANSITIONS: ReadonlyArray<{ from: TaskState; event: TaskEvent; to: TaskState | 'settled' }> = [
  { from: 'pending', event: 'due', to: 'firing' },
  { from: 'pending', event: 'trigger', to: 'firing' },
  { from: 'interrupted', event: 'due', to: 'firing' },
  { from: 'interrupted', event: 'trigger', to: 'firing' },
  { from: 'paused', event: 'trigger', to: 'firing' }, // manual run ignores pause
  { from: 'done', event: 'trigger', to: 'firing' }, // manual re-run of a finished once task
  { from: 'firing', event: 'queue', to: 'queued' }, // the session is busy
  { from: 'queued', event: 'start', to: 'firing' }, // its turn has come
  { from: 'queued', event: 'settle', to: 'settled' }, // removed from the queue
  { from: 'queued', event: 'boot', to: 'pending' }, // the queue died with the process; nothing was sent
  { from: 'firing', event: 'settle', to: 'settled' },
  { from: 'firing', event: 'boot', to: 'interrupted' }, // the process died mid-run
];

export function canTransition(t: ScheduledTask, event: TaskEvent): boolean {
  const from = taskState(t);
  return TRANSITIONS.some((r) => r.from === from && r.event === event);
}

/** Checked on the locked record, so the panel and the CLI get the same answer. */
function assertNotFinished(t: ScheduledTask): void {
  if (!canPauseOrResume(t)) {
    throw new ValidationError({ field: 'state', reason: 'the task has finished; set a new schedule with edit (--in / --every / --cron) instead' });
  }
}

// ============================================
// Task patches — every change is a command applied to the current record
// ============================================

/** A change to one task, computed from its CURRENT stored state; null = no change. */
type TaskPatch = (task: ScheduledTask) => Partial<ScheduledTask> | null;

/** Fields only the scheduler writes; stripped from add / update input. */
const SERVER_OWNED: ReadonlyArray<keyof ScheduledTask> = ['firingSince', 'queuedSince', 'lastError'];

function withoutServerOwned<T extends Partial<ScheduledTask>>(fields: T): T {
  const copy = { ...fields };
  for (const k of SERVER_OWNED) delete copy[k];
  return copy;
}

/**
 * First point of the grid `anchor + k * interval` strictly after `now` (the anchor
 * itself while it is still ahead). Interval tasks fire on this fixed grid rather than
 * "last run end + interval", so run duration never accumulates as drift, and a missed
 * slot (process down, machine asleep, outside the active range) is skipped, not replayed.
 */
export function nextIntervalFire(anchor: number, intervalMinutes: number, now: number): number {
  if (anchor > now) return anchor;
  const step = intervalMinutes * 60000;
  return anchor + (Math.floor((now - anchor) / step) + 1) * step;
}

/** Next occurrence of a recurring task; a once task keeps its own time. */
function nextOccurrence(t: ScheduledTask, now: number): number {
  // nextFireTime is always a grid point (create / edit seed it from startAt or
  // "now + interval"), so stepping from it keeps the same grid with no extra state.
  if (t.type === 'interval' && t.intervalMinutes) return nextIntervalFire(t.nextFireTime, t.intervalMinutes, now);
  if (t.type === 'cron' && t.cron) return getNextCronTime(t.cron, new Date(now), t.timeZone);
  return t.nextFireTime;
}

/**
 * Check whether `now` falls within the active time range of an interval task.
 * Supports cross-midnight ranges such as 22:00 ~ 06:00.
 */
function isInActiveRange(task: ScheduledTask, now = new Date()): boolean {
  if (task.type !== 'interval' || !task.activeFrom || !task.activeTo) return true;
  const [fh, fm] = task.activeFrom.split(':').map(Number);
  const [th, tm] = task.activeTo.split(':').map(Number);
  const current = now.getHours() * 60 + now.getMinutes();
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  return from <= to ? current >= from && current <= to : current >= from || current <= to;
}

/**
 * Claim a run on disk before anything is sent. A scheduled `once` run is marked
 * completed here, not after the run: if the process dies mid-run the task must
 * not come back as pending (at most once).
 */
const claimRun = (event: RunTrigger, now: number): TaskPatch => (t) => ({
  firingSince: now,
  ...(event === 'due' && t.type === 'once' ? { completed: true } : {}),
});

/**
 * The claimed run waits in its session's queue. Nothing has been sent, so a scheduled
 * `once` task is not completed yet; startRun completes it again, on disk, before its turn.
 */
const queueRun = (event: RunTrigger): TaskPatch => (t) => ({
  queuedSince: Date.now(),
  ...(event === 'due' && t.type === 'once' ? { completed: false } : {}),
});

const startRun = (event: RunTrigger): TaskPatch => (t) => ({
  queuedSince: undefined,
  ...(event === 'due' && t.type === 'once' ? { completed: true } : {}),
});

/** Give up a claim whose message was never sent; the schedule goes on from the record. */
const RELEASED: Partial<ScheduledTask> = { firingSince: undefined, queuedSince: undefined };

/** A `once` task whose moment has come but whose scheduled run was never sent. */
const isUnsentOnce = (t: ScheduledTask, now: number) => t.type === 'once' && !t.completed && t.nextFireTime <= now;

/**
 * Record a finished run on the current record. A manual run keeps the schedule
 * and never trips the circuit breaker; a scheduled one completes a once task,
 * auto-pauses a recurring task that keeps failing, or advances it.
 *
 * A cancelled run (its queued message was removed) never ran: it consumes the occurrence,
 * but is neither a success nor a failure, and the user who removed it needs no notice.
 */
const settleRun = (event: RunTrigger, { result, error }: TaskRunOutcome, now: number, deadline?: number): TaskPatch => (t) => {
  const failures = t.consecutiveFailures ?? 0;
  const consecutiveFailures = result === 'success' ? 0 : result === 'error' ? failures + 1 : failures;
  const base: Partial<ScheduledTask> = {
    ...RELEASED,
    lastResult: result,
    lastError: error,
    ...(result === 'cancelled' ? {} : { lastFiredAt: now, consecutiveFailures, unread: true }),
  };
  // claimRun consumes a one-shot. An edit during dispatch owns the new deadline.
  if (event === 'trigger' || t.nextFireTime !== deadline) return base;
  if (t.type === 'once') return { ...base, completed: true };
  if (result === 'error' && consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return { ...base, paused: true };
  return { ...base, nextFireTime: nextOccurrence(t, now) };
};

/** A claim found on startup: the previous process died mid-run. Never re-sent. */
const interruptRun: TaskPatch = () => ({
  firingSince: undefined,
  lastResult: 'interrupted',
  lastError: undefined,
  unread: true,
});

/**
 * A queued run found on startup: the queue was process memory, and startRun reaches disk
 * before anything is sent, so this one never ran. A `once` task is simply still due (arm()
 * applies its grace window); any other run is over, and says so.
 */
const dropQueuedRun: TaskPatch = (t) => ({
  ...RELEASED,
  ...(isUnsentOnce(t, Date.now()) ? {} : { lastResult: 'missed' as const, lastError: undefined, unread: true }),
});

/** Whether an edit leaves a queued run without a reason to happen: it is another run now. */
function replacesQueuedRun(before: ScheduledTask, after: ScheduledTask): boolean {
  const schedule = ['sessionId', 'type', 'intervalMinutes', 'activeFrom', 'activeTo', 'startAt', 'cron', 'timeZone'] as const;
  return schedule.some((key) => (before[key] ?? null) !== (after[key] ?? null))
    || (after.type === 'once' && before.nextFireTime !== after.nextFireTime);
}

// ============================================
// TaskStore — the only reader / writer of scheduled-tasks.json
// ============================================

/**
 * scheduled-tasks.json is the single source of truth. Every write is a patch
 * applied by task id to the record as it is on disk right now, under the file
 * lock, so concurrent changes (a run settling, the user marking read, an edit)
 * never overwrite one another. The strict read refuses a corrupt file rather
 * than writing defaults over it.
 */
class TaskStore {
  constructor(private readonly file: string) {}

  read(): Promise<ScheduledTask[]> {
    return withFileLock(this.file, () => readJsonFileForUpdate<ScheduledTask[]>(this.file, []));
  }

  /** Apply `patch` to task `id`; the updated task, or null if absent or unchanged. */
  update(id: string, patch: TaskPatch): Promise<ScheduledTask | null> {
    return withFileLock(this.file, async () => {
      const all = await readJsonFileForUpdate<ScheduledTask[]>(this.file, []);
      const i = all.findIndex((t) => t.id === id);
      if (i === -1) return null;
      const fields = patch(all[i]);
      if (!fields) return null;
      all[i] = { ...all[i], ...fields };
      await writeJsonFile(this.file, all);
      return all[i];
    });
  }

  /** Apply `patch` to every task; writes only when something changed. */
  updateAll(patch: TaskPatch): Promise<number> {
    return withFileLock(this.file, async () => {
      const all = await readJsonFileForUpdate<ScheduledTask[]>(this.file, []);
      let changed = 0;
      for (let i = 0; i < all.length; i++) {
        const fields = patch(all[i]);
        if (!fields) continue;
        all[i] = { ...all[i], ...fields };
        changed++;
      }
      if (changed) await writeJsonFile(this.file, all);
      return changed;
    });
  }

  add(task: ScheduledTask): Promise<ScheduledTask[]> {
    return mutateJsonFile<ScheduledTask[]>(this.file, [], (all) => [...all, task]);
  }

  /** The removed task, or null if absent. */
  remove(id: string): Promise<ScheduledTask | null> {
    return withFileLock(this.file, async () => {
      const all = await readJsonFileForUpdate<ScheduledTask[]>(this.file, []);
      const i = all.findIndex((t) => t.id === id);
      if (i === -1) return null;
      const [removed] = all.splice(i, 1);
      await writeJsonFile(this.file, all);
      return removed;
    });
  }
}

// ============================================
// ScheduledTaskManager Singleton
// ============================================

type TaskFiredCallback = (task: ScheduledTask) => void;

class ScheduledTaskManager {
  private readonly store = new TaskStore(SCHEDULED_TASKS_FILE);
  /** Timers by task id. Holds no task state — every decision re-reads the store. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private initPromise: Promise<void> | null = null;
  /** Set when the task file exists but does not parse; see init(). */
  private loadFailed = false;
  private onTaskFired: TaskFiredCallback | null = null;

  /**
   * Ensure the manager is initialized (lazy init; supports calls from different module instances in API routes).
   */
  async ensureInit(): Promise<void> {
    return this.init();
  }

  /**
   * Initialize: recover runs cut off by the previous process, then arm timers. Tasks
   * belong to this data dir (COCKPIT_DIR), not a port — a single instance per data
   * dir is enforced at startup (server.mjs's health-probe lock).
   */
  init(): Promise<void> {
    return this.initPromise ??= this.boot();
  }

  private async boot(): Promise<void> {

    // The strict read throws on a malformed file (deliberately — see
    // readJsonFileForUpdate). This is the boot path: server.mjs awaits init() with
    // no error boundary, so letting it propagate would turn one bad byte in
    // scheduled-tasks.json into "Cockpit will not start". Run with no timers, say
    // so loudly, and leave the file alone — every write path uses the same strict
    // read, so nothing overwrites what the user has to repair by hand.
    let tasks: ScheduledTask[];
    try {
      tasks = await this.store.read();
    } catch (error) {
      this.loadFailed = true;
      console.error(
        `[ScheduledTaskManager] ${SCHEDULED_TASKS_FILE} could not be read — NO scheduled task will fire until it is fixed. The file has been left untouched:`,
        error,
      );
      return;
    }

    console.log(`[ScheduledTaskManager] Loaded ${tasks.length} scheduled tasks`);

    // A claim on disk at startup means the previous process died mid-run. Record it
    // as interrupted; never re-send it (at most once). One still queued was never sent.
    for (const t of tasks) {
      if (!canTransition(t, 'boot')) continue;
      if (taskState(t) === 'queued') {
        console.warn(`[ScheduledTask] task ${t.id} was still queued when the previous process ended; its run was not sent`);
        await this.store.update(t.id, dropQueuedRun);
        continue;
      }
      console.warn(`[ScheduledTask] task ${t.id} was cut off mid-run by the previous process; marking interrupted`);
      await this.store.update(t.id, interruptRun);
    }

    for (const t of await this.store.read()) {
      // A stored expression outside the cron grammar can never fire again. Say so
      // once per boot instead of letting the task quietly stop.
      if (t.type === 'cron' && t.cron && !validTaskCron(t.cron)) {
        console.warn(`[ScheduledTask] task ${t.id} has an invalid cron "${t.cron}" and will not fire until it is edited`);
      }
      await this.arm(t);
    }
  }

  /** True when init() could not parse the task file: no timers, and no writes. */
  isLoadFailed(): boolean {
    return this.loadFailed;
  }

  /**
   * Register a task-fired callback (used for WS broadcast).
   */
  setOnTaskFired(cb: TaskFiredCallback): void {
    this.onTaskFired = cb;
  }

  /**
   * Return all tasks, sorted by sortIndex (tasks without one fall back to createdAt).
   */
  async getTasks(): Promise<ScheduledTask[]> {
    await this.ensureInit();
    const tasks = await this.store.read();
    tasks.sort((a, b) => (a.sortIndex ?? a.createdAt) - (b.sortIndex ?? b.createdAt));
    return tasks;
  }

  /**
   * Add a task.
   */
  async addTask(task: ScheduledTask, options: { noHistory?: boolean } = {}): Promise<ScheduledTask> {
    await this.ensureInit();
    const fullTask = withoutServerOwned({ ...task });
    // Before the task exists, so its first run already reads the toggle.
    if (options.noHistory !== undefined) await setSessionNoHistory(fullTask.cwd, fullTask.sessionId, options.noHistory);
    await this.store.add(fullTask);
    await this.arm(fullTask);
    return fullTask;
  }

  /**
   * Update a task: patch the given fields onto its current record and re-arm its timer.
   */
  async updateTask(
    id: string,
    fields: Partial<ScheduledTask>,
    options: { noHistory?: boolean } = {},
  ): Promise<ScheduledTask | null> {
    await this.ensureInit();
    const patch = withoutServerOwned(fields);
    if ('engine' in patch && (!patch.engine || !SCHEDULABLE_ENGINES.includes(patch.engine))) {
      throw new ValidationError({ field: 'engine', reason: 'Unknown task engine' });
    }
    let before: ScheduledTask | undefined;
    let replaced = false;
    /** What the edit does to a run that waits in the queue; decided on the locked record. */
    const withQueuedRun = (current: ScheduledTask, next: Partial<ScheduledTask>): Partial<ScheduledTask> => {
      before = current;
      replaced = taskState(current) === 'queued' && replacesQueuedRun(current, { ...current, ...next });
      if (!replaced) return next;
      // Moved while due: it is due now, in the new session.
      const now = Date.now();
      const dueNow = !('nextFireTime' in next) && isUnsentOnce({ ...current, ...next }, now);
      return { ...next, ...RELEASED, ...(dueNow ? { nextFireTime: now } : {}) };
    };
    const task = await this.store.update(id, (current) => {
      const next: Partial<ScheduledTask> = { ...patch };
      // Moved onto another session: the last result and unread mark were about
      // the old one, and the model is the new session's. Its toggle is its own.
      if ('sessionId' in patch && patch.sessionId !== current.sessionId) {
        Object.assign(next, { lastResult: undefined, lastError: undefined, unread: false, model: undefined });
      }
      // Partial edits can change just the expression or just the zone. Resolve
      // both from the same locked record that will hold the new timestamp.
      if ('cron' in next || 'timeZone' in next || next.type === 'cron') {
        const merged = { ...current, ...next };
        if (merged.type === 'cron') {
          if (typeof merged.cron !== 'string' || !merged.cron.trim()) {
            throw new ValidationError({ field: 'cron', reason: 'missing expression' });
          }
          const nextFireTime = getNextCronTime(merged.cron, new Date(), merged.timeZone);
          if (!nextFireTime) throw new ValidationError({ field: 'cron', reason: 'Invalid cron schedule' });
          return withQueuedRun(current, { ...next, nextFireTime });
        }
        if (merged.timeZone) {
          throw new ValidationError({ field: 'timeZone', reason: 'only supported for cron tasks' });
        }
      }
      return withQueuedRun(current, next);
    });
    if (task && before && taskState(before) === 'queued') {
      const text = buildTaskPrompt(task);
      if (replaced) this.withdraw(before);
      else if (text !== buildTaskPrompt(before)) {
        editQueue(before.sessionId, { action: 'update', id: queueMessageId(before), text });
      }
    }
    if (task && options.noHistory !== undefined) await setSessionNoHistory(task.cwd, task.sessionId, options.noHistory);
    if (task) await this.arm(task);
    return task;
  }

  /**
   * Delete a task.
   */
  async deleteTask(id: string): Promise<boolean> {
    await this.ensureInit();
    const removed = await this.store.remove(id);
    if (!removed) return false;
    this.clearTimer(id);
    this.withdraw(removed);
    return true;
  }

  /**
   * Pause a task. A run still waiting in the queue does not happen; one that has started
   * goes on, as ever.
   */
  async pauseTask(id: string): Promise<ScheduledTask | null> {
    await this.ensureInit();
    let before: ScheduledTask | undefined;
    const task = await this.store.update(id, (t) => {
      assertNotFinished(t);
      before = t;
      return { paused: true, ...(taskState(t) === 'queued' ? RELEASED : {}) };
    });
    if (task && before) this.withdraw(before);
    if (task) await this.arm(task);
    return task;
  }

  /**
   * Resume a task: recalculate an expired fire time and reset the failure counter, so a
   * resumed task (incl. one auto-paused by the circuit breaker) gets a fresh set of
   * attempts instead of re-tripping on the first failure.
   */
  async resumeTask(id: string): Promise<ScheduledTask | null> {
    await this.ensureInit();
    const now = Date.now();
    const task = await this.store.update(id, (t) => (assertNotFinished(t), {
      paused: false,
      consecutiveFailures: 0,
      // An expired once task is rescheduled a minute out.
      nextFireTime: t.nextFireTime > now ? t.nextFireTime : t.type === 'once' ? now + 60000 : nextOccurrence(t, now),
    }));
    if (task) await this.arm(task);
    return task;
  }

  /**
   * Manually trigger a task. Runs in the background and returns immediately (a run can
   * take minutes); does not change the existing schedule.
   *
   * @returns false when no task has this id. True means the task exists and the run
   * was queued — NOT that it started: a task already in flight rejects the claim.
   */
  async triggerTask(id: string): Promise<boolean> {
    await this.ensureInit();
    const exists = (await this.store.read()).some((t) => t.id === id);
    if (!exists) return false;
    this.runTask(id, 'trigger').catch((err) => {
      console.error(`[ScheduledTask] Manual trigger failed for ${id}:`, err);
    });
    return true;
  }

  /**
   * Persist a mid-run session rebind (see rebindTaskSession) without waiting for the run
   * to end, and tell the board, which otherwise keeps the dead id — and its preview pane
   * keeps polling a transcript that does not exist — for the entire run.
   */
  async persistSessionRebind(id: string, sessionId: string): Promise<void> {
    // Unmanaged task — a direct sendChatMessageEff call (tests), or one deleted mid-run.
    const task = await this.store.update(id, () => ({ sessionId }));
    if (task) this.onTaskFired?.(task);
  }

  /** The run claimed as `claim` waits in its session's queue; no-op once the claim is gone. */
  async markQueued(id: string, claim: number | undefined, trigger: RunTrigger): Promise<void> {
    const task = await this.store.update(id, (t) =>
      t.firingSince === claim && canTransition(t, 'queue') ? queueRun(trigger)(t) : null);
    if (task) this.onTaskFired?.(task);
  }

  /**
   * The queue is about to start the run claimed as `claim`: recorded on disk first, so a
   * crash from here on finds a run in flight and never re-sends it. Null when the run is
   * no longer wanted (task deleted, paused, rescheduled or moved meanwhile).
   */
  async startQueuedRun(id: string, claim: number | undefined, trigger: RunTrigger): Promise<ScheduledTask | null> {
    let started = false;
    const task = await this.store.update(id, (t) => {
      if (t.firingSince !== claim || !canTransition(t, 'start')) return null;
      // Paused in the instant before the run was recorded as queued.
      if (trigger === 'due' && t.paused) return RELEASED;
      started = true;
      return startRun(trigger)(t);
    });
    if (task) this.onTaskFired?.(task);
    return started ? task : null;
  }

  /**
   * Mark a task as read.
   *
   * @returns false when no task has this id. The return value used to be
   * discarded, which is why markRead answered 200 for a task that does not
   * exist while pause/resume/update answered 404.
   */
  async markRead(id: string): Promise<boolean> {
    await this.ensureInit();
    return (await this.store.update(id, () => ({ unread: false }))) !== null;
  }

  /**
   * Mark tasks as read by sessionId (called when user views a tab).
   */
  async markReadBySessionId(sessionId: string, options: { cwd?: string; engine?: string; readBefore?: number } = {}): Promise<void> {
    await this.ensureInit();
    await this.store.updateAll((t) => {
      if (!t.unread || (options.cwd && t.cwd !== options.cwd)
        || (options.engine && (t.engine ?? 'claude') !== options.engine)
        || (options.readBefore !== undefined && (t.lastFiredAt ?? t.createdAt) > options.readBefore)) return null;
      const matches = t.sessionId === sessionId || (t.engine === 'codex'
        && normalizeCodexSessionId(t.sessionId) === normalizeCodexSessionId(sessionId));
      return matches ? { unread: false } : null;
    });
  }

  /**
   * Mark all tasks as read.
   */
  async markAllRead(): Promise<void> {
    await this.ensureInit();
    await this.store.updateAll((t) => (t.unread ? { unread: false } : null));
  }

  /**
   * Reorder tasks by writing sortIndex values based on the given id array order.
   */
  async reorderTasks(orderedIds: string[]): Promise<void> {
    await this.ensureInit();
    await this.store.updateAll((t) => {
      const i = orderedIds.indexOf(t.id);
      return i === -1 || t.sortIndex === i ? null : { sortIndex: i };
    });
  }

  // ---- Internal ----

  /**
   * Take a queued run's message out of its session's queue. The record has already let the
   * run go, so if its turn is just being started, startQueuedRun turns it down instead.
   */
  private withdraw(task: ScheduledTask): void {
    if (taskState(task) === 'queued') editQueue(task.sessionId, { action: 'remove', id: queueMessageId(task) });
  }

  /**
   * (Re)arm the timer for a task from its stored state. An expired recurring task gets
   * its next occurrence; an expired `once` task fires on this boot if it came due within
   * MISSED_ONCE_GRACE_MS (timers do not survive the process), and is retired unrun past it.
   */
  private async arm(task: ScheduledTask): Promise<void> {
    this.clearTimer(task.id);
    if (task.paused || task.completed || task.firingSince || !task.nextFireTime) return;

    const now = Date.now();
    let fireAt = task.nextFireTime;
    if (fireAt <= now) {
      const stillDue = (current: ScheduledTask) =>
        current.nextFireTime === task.nextFireTime && canTransition(current, 'due');
      if (task.type !== 'once') {
        const advanced = await this.store.update(task.id, current =>
          stillDue(current) ? { nextFireTime: nextOccurrence(current, now) } : null);
        if (!advanced?.nextFireTime) return;
        fireAt = advanced.nextFireTime;
      } else if (now - fireAt <= MISSED_ONCE_GRACE_MS) {
        console.log(
          `[ScheduledTask] once task ${task.id} came due ${Math.round((now - fireAt) / 1000)}s ago while down; firing now`,
        );
      } else {
        // Missed by more than the grace window: retire it, but leave a trail. Flipping
        // `completed` alone made an un-run task render identically to a failed one, with
        // nothing in the log and no unread marker to say it never ran.
        const missed = await this.store.update(task.id, current => !stillDue(current) ? null : ({
          completed: true, unread: true, lastResult: 'missed',
        }));
        if (!missed) return;
        console.warn(
          `[ScheduledTask] once task ${task.id} missed its fire time by ${Math.round((now - fireAt) / 60000)}min (grace ${MISSED_ONCE_GRACE_MS / 60000}min); not running`,
        );
        return;
      }
    }

    // Node converts delays over 2^31-1 ms to 1 ms. Wake early and re-arm a
    // distant monthly/annual trigger instead of claiming it immediately.
    const maxDelay = 2_147_483_647;
    const delay = Math.max(0, fireAt - now);
    const timer = setTimeout(() => {
      this.timers.delete(task.id);
      if (delay > maxDelay && Date.now() < fireAt) {
        void this.arm({ ...task, nextFireTime: fireAt }).catch(err => console.error('[ScheduledTask] Re-arm failed', err));
        return;
      }
      this.runTask(task.id, 'due', fireAt).catch((err) => {
        console.error(`[ScheduledTask] Scheduled run failed for ${task.id}:`, err);
      });
    }, Math.min(maxDelay, delay));
    this.timers.set(task.id, timer);
  }

  private clearTimer(id: string): void {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
  }

  /**
   * One run, scheduled or manual (Template Method): guard → claim → send → settle →
   * re-arm → notify. The guard and the claim happen in ONE locked patch, so two
   * triggers racing for the same task cannot both start a run, and the claim reaches
   * disk before anything is sent.
   */
  private async runTask(id: string, event: RunTrigger, deadline?: number): Promise<void> {
    // Assigned inside the locked patch below; `as` keeps TS from narrowing it to 'rejected'.
    let outcome = 'rejected' as 'claimed' | 'outside-range' | 'rejected';
    const claimed = await this.store.update(id, (t) => {
      // A cleared timeout may already have queued its claim behind an edit.
      if (event === 'due' && t.nextFireTime !== deadline) return null;
      if (!canTransition(t, event)) return null;
      if (event === 'due' && !isInActiveRange(t)) {
        outcome = 'outside-range';
        return { nextFireTime: nextOccurrence(t, Date.now()) };
      }
      outcome = 'claimed';
      return claimRun(event, Date.now())(t);
    });

    if (outcome === 'outside-range' && claimed) {
      console.log(`[ScheduledTask] Skipping task ${id}: outside active range ${claimed.activeFrom}-${claimed.activeTo}`);
      await this.arm(claimed);
      return;
    }
    if (outcome !== 'claimed' || !claimed) {
      console.warn(`[ScheduledTask] Not running ${id} (${event}): not runnable in its current state`);
      return;
    }

    console.log(`[ScheduledTask] ${event === 'due' ? 'Firing' : 'Manual trigger'} ${id}: "${claimed.message}"`);
    const claim = claimed.firingSince;
    let result: TaskRunOutcome = { result: 'error' };
    try {
      result = await sendChatMessage(claimed, event);
    } finally {
      // Settled by id on the CURRENT record: edits made during the run survive, and the
      // result lands even if the task object changed meanwhile. Only on its own claim: a
      // run withdrawn from the queue may already have been followed by another.
      const settled = await this.store.update(id, (t) =>
        t.firingSince === claim && canTransition(t, 'settle') ? settleRun(event, result, Date.now(), deadline)(t) : null,
      );
      if (settled) {
        if (settled.paused && !claimed.paused && event === 'due') {
          console.warn(
            `[ScheduledTask] auto-paused task ${id} after ${settled.consecutiveFailures} consecutive failures`,
          );
        }
        await this.arm(settled);
        this.onTaskFired?.(settled);
      }
    }
  }
}

// Global singleton — pinned to globalThis so that the Next.js custom-server
// topology cannot duplicate it. server.mjs imports this file via the Node ESM
// loader (`@cockpit/feature-agent/server/scheduledTasks` through tsx in dev, or
// `./dist/scheduledTasks.mjs` in prod), while API routes import it as
// `@cockpit/feature-agent/server/scheduledTasks` through the
// webpack/turbopack bundle inside `.next/server`. Those two loaders do not
// share a module cache, so a plain `export const x = new X()` would run twice
// in one process — each instance would set its own setTimeout per task and the
// scheduled prompt would be double-dispatched, tripping Anthropic's burst rate
// limit. Following the same pattern as PgPoolManager / RedisManager / etc.
const g = globalThis as unknown as { __scheduledTaskManager?: ScheduledTaskManager };
export const scheduledTaskManager = g.__scheduledTaskManager ?? (g.__scheduledTaskManager = new ScheduledTaskManager());
