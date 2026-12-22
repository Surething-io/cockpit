/**
 * scheduledTasksApi.ts — Effect facade over the ScheduledTaskManager singleton.
 *
 * Wraps the manager's 11 public methods as Effects, mapping errors uniformly
 * to AppError / NotFoundError. Route handlers and WS subscribers no longer need
 * their own `Effect.tryPromise({try, catch})` boilerplate.
 *
 * The manager's internal setTimeout / Map<id, Timeout> scheduling is left
 * untouched (BACKLOG): replacing the timer with a SchedulerLive Fiber requires
 * a separate pass and involves HMR / dual-instance / reentrancy pitfalls.
 */
import { DateTime, Effect, Option } from "effect"
import { AppError, NotFoundError, ValidationError } from "@cockpit/effect-core"
import {
  scheduledTaskManager,
  nextIntervalFire,
  buildTaskPrompt,
  type ScheduledTask,
} from "../server/scheduledTasks"
import type { RawPatchRequest } from "../contract/scheduledTasks"

// ─────────────────────────────────────────────────────────
// Read
// ─────────────────────────────────────────────────────────

export const getTasksEff: Effect.Effect<
  ReadonlyArray<ScheduledTask>,
  AppError
> = Effect.tryPromise({
  try: () => scheduledTaskManager.getTasks(),
  catch: (cause) =>
    new AppError({ message: "scheduler.getTasks failed", cause }),
})

export const getUnreadCountEff: Effect.Effect<number, AppError> =
  Effect.tryPromise({
    try: () => scheduledTaskManager.getUnreadCount(),
    catch: (cause) =>
      new AppError({ message: "scheduler.getUnreadCount failed", cause }),
  })

/** Combined GET list + unread count; on failure falls back to an empty result. */
/**
 * Each task is returned with `resolvedPrompt` — the exact string the dispatcher
 * will send. Computing it here rather than re-deriving it in the panel keeps the
 * card honest by construction: a taskFile task's prompt wording lives in exactly
 * one place (buildTaskPrompt), so changing it can't silently leave the UI
 * advertising a message the agent never receives.
 *
 * Slash commands are still expanded later, at dispatch (resolveCommandPrompt) —
 * as they always have been for typed messages too.
 */
export const getTasksAndUnreadEff: Effect.Effect<
  {
    tasks: ReadonlyArray<ScheduledTask & { resolvedPrompt: string }>
    unreadCount: number
  },
  never
> = Effect.gen(function* () {
  const tasks = yield* getTasksEff
  const unreadCount = yield* getUnreadCountEff
  return {
    tasks: tasks.map((task) => ({
      ...task,
      resolvedPrompt: buildTaskPrompt(task),
    })),
    unreadCount,
  }
}).pipe(Effect.orElseSucceed(() => ({ tasks: [], unreadCount: 0 })))

// ─────────────────────────────────────────────────────────
// Write — CRUD
// ─────────────────────────────────────────────────────────

/** Omit to preserve the zone on edit. An empty selection restores server time. */
export function taskTimeZoneEff(value: unknown, type: unknown): Effect.Effect<string | undefined, ValidationError> {
  if (value == null || value === "") return Effect.succeed(undefined)
  if (type !== undefined && type !== "cron") {
    return Effect.fail(new ValidationError({ field: "timeZone", reason: "only supported for cron tasks" }))
  }
  if (typeof value !== "string" || /^[+-]/.test(value) || Option.isNone(DateTime.zoneMakeNamed(value))) {
    return Effect.fail(new ValidationError({ field: "timeZone", reason: "expected an IANA name such as Asia/Shanghai" }))
  }
  return Effect.succeed(value)
}

export const addTaskEff = (
  task: ScheduledTask
): Effect.Effect<ScheduledTask, AppError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.addTask(task),
    catch: (cause) =>
      new AppError({ message: "scheduler.addTask failed", cause }),
  })

/** updateTask: throws AppError on failure; throws NotFoundError when the task is not found. */
export const updateTaskEff = (
  id: string,
  fields: Partial<ScheduledTask>
): Effect.Effect<ScheduledTask, AppError | NotFoundError | ValidationError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.updateTask(id, fields),
    catch: (cause) =>
      cause instanceof ValidationError ? cause : new AppError({ message: "scheduler.updateTask failed", cause }),
  }).pipe(
    Effect.flatMap((task) =>
      task
        ? Effect.succeed(task)
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

export const deleteTaskEff = (
  id: string
): Effect.Effect<void, AppError | NotFoundError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.deleteTask(id),
    catch: (cause) =>
      new AppError({ message: "scheduler.deleteTask failed", cause }),
  }).pipe(
    Effect.flatMap((ok) =>
      ok
        ? Effect.void
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

// ─────────────────────────────────────────────────────────
// Lifecycle actions
// ─────────────────────────────────────────────────────────

export const pauseTaskEff = (
  id: string
): Effect.Effect<ScheduledTask, AppError | NotFoundError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.pauseTask(id),
    catch: (cause) =>
      new AppError({ message: "scheduler.pauseTask failed", cause }),
  }).pipe(
    Effect.flatMap((task) =>
      task
        ? Effect.succeed(task)
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

export const resumeTaskEff = (
  id: string
): Effect.Effect<ScheduledTask, AppError | NotFoundError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.resumeTask(id),
    catch: (cause) =>
      new AppError({ message: "scheduler.resumeTask failed", cause }),
  }).pipe(
    Effect.flatMap((task) =>
      task
        ? Effect.succeed(task)
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

/** Fails NotFoundError for an unknown id, matching pause / resume / update. */
export const triggerTaskEff = (
  id: string
): Effect.Effect<void, AppError | NotFoundError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.triggerTask(id),
    catch: (cause) =>
      new AppError({ message: "scheduler.triggerTask failed", cause }),
  }).pipe(
    Effect.flatMap((found) =>
      found
        ? Effect.void
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

/** Fails NotFoundError for an unknown id, matching pause / resume / update. */
export const markReadEff = (
  id: string
): Effect.Effect<void, AppError | NotFoundError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.markRead(id),
    catch: (cause) =>
      new AppError({ message: "scheduler.markRead failed", cause }),
  }).pipe(
    Effect.flatMap((found) =>
      found
        ? Effect.void
        : Effect.fail(new NotFoundError({ resource: "task", id }))
    )
  )

export const markReadBySessionIdEff = (
  sessionId: string,
  options: { cwd?: string; engine?: string; readBefore?: number } = {}
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.markReadBySessionId(sessionId, options),
    catch: (cause) =>
      new AppError({ message: "scheduler.markReadBySessionId failed", cause }),
  })

export const markAllReadEff: Effect.Effect<void, AppError> = Effect.tryPromise({
  try: () => scheduledTaskManager.markAllRead(),
  catch: (cause) =>
    new AppError({ message: "scheduler.markAllRead failed", cause }),
})

export const reorderTasksEff = (
  orderedIds: ReadonlyArray<string>
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: () => scheduledTaskManager.reorderTasks([...orderedIds]),
    catch: (cause) =>
      new AppError({ message: "scheduler.reorderTasks failed", cause }),
  })

// ─────────────────────────────────────────────────────────
// PATCH action dispatcher: collapses the ~80-line if/else chain from the route handler
// ─────────────────────────────────────────────────────────

/** Re-exported from the wire contract so both sides share one list. */
export type { PatchAction } from "../contract/scheduledTasks"

/** Actions that name a single task and therefore require `id`. */
const TASK_SCOPED = new Set([
  "pause",
  "resume",
  "trigger",
  "markRead",
  "update",
])

/**
 * PATCH dispatcher.
 *
 * Validation lives HERE rather than in the route, because whether `id` is
 * required depends on the action. The route used to gate on `id` up front,
 * which forced id-less actions to invent a placeholder and made a missing id
 * indistinguishable from an action that never wanted one.
 *
 * Every exit is now explicit: an unrecognised action, or a recognised one whose
 * arguments are the wrong shape, fails as ValidationError (400). Nothing falls
 * through to `updateTask` any more — that fallthrough reported bad arguments as
 * "task not found", and silently merged arbitrary fields into a task whenever
 * the caller happened to pass a real id.
 */
export const dispatchPatchEff = (
  body: RawPatchRequest
): Effect.Effect<
  { task: ScheduledTask | null; simpleSuccess: boolean },
  AppError | NotFoundError | ValidationError
> => {
  const { action, fields } = body

  if (typeof action !== "string" || !action) {
    return Effect.fail(new ValidationError({ field: "action", reason: "missing" }))
  }

  // `id` is required for exactly the task-scoped actions, and meaningless for
  // the rest — so it is checked here, not before the dispatch.
  let id = ""
  if (TASK_SCOPED.has(action)) {
    if (typeof body.id !== "string" || !body.id) {
      return Effect.fail(new ValidationError({ field: "id", reason: "missing" }))
    }
    id = body.id
  }

  if (action === "pause") {
    return pauseTaskEff(id).pipe(
      Effect.map((task) => ({ task, simpleSuccess: false }))
    )
  }
  if (action === "resume") {
    return resumeTaskEff(id).pipe(
      Effect.map((task) => ({ task, simpleSuccess: false }))
    )
  }
  if (action === "trigger") {
    return triggerTaskEff(id).pipe(
      Effect.as({ task: null, simpleSuccess: true })
    )
  }
  if (action === "markRead") {
    return markReadEff(id).pipe(
      Effect.as({ task: null, simpleSuccess: true })
    )
  }
  if (action === "markReadBySessionId") {
    if (typeof fields?.sessionId !== "string" || !fields.sessionId) {
      return Effect.fail(
        new ValidationError({
          field: "fields.sessionId",
          reason: "missing or not a string",
        })
      )
    }
    if ((fields.cwd !== undefined && typeof fields.cwd !== "string")
      || (fields.engine !== undefined && typeof fields.engine !== "string")
      || (fields.readBefore !== undefined && (typeof fields.readBefore !== "number" || !Number.isFinite(fields.readBefore)))) {
      return Effect.fail(new ValidationError({ field: "fields", reason: "invalid read boundary" }))
    }
    return markReadBySessionIdEff(fields.sessionId, {
      cwd: fields.cwd as string | undefined,
      engine: fields.engine as string | undefined,
      readBefore: fields.readBefore as number | undefined,
    }).pipe(
      Effect.as({ task: null, simpleSuccess: true })
    )
  }
  if (action === "markAllRead") {
    return markAllReadEff.pipe(
      Effect.as({ task: null, simpleSuccess: true })
    )
  }
  if (action === "reorder") {
    if (!Array.isArray(fields?.orderedIds)) {
      return Effect.fail(
        new ValidationError({
          field: "fields.orderedIds",
          reason: "missing or not an array",
        })
      )
    }
    return reorderTasksEff(fields.orderedIds as string[]).pipe(
      Effect.as({ task: null, simpleSuccess: true })
    )
  }
  if (action === "update") {
    if (!fields) {
      return Effect.fail(
        new ValidationError({ field: "fields", reason: "missing" })
      )
    }
    const now = Date.now()
    const updatedFields: Record<string, unknown> = { ...fields }
    // message and taskFile are mutually exclusive. updateTask merges fields onto the
    // stored task, so switching a task from one mode to the other has to blank the
    // other field explicitly — otherwise the old value survives and buildTaskPrompt,
    // which prefers taskFile, would keep dispatching a file the user just replaced
    // with a typed message.
    if ("taskFile" in fields || "message" in fields) {
      const file =
        typeof fields.taskFile === "string" ? fields.taskFile.trim() : ""
      updatedFields.taskFile = file || undefined
      updatedFields.message = file
        ? ""
        : typeof fields.message === "string"
          ? fields.message.trim()
          : ""
    }
    // A schedule belongs to one type. updateTask merges, so switching type has to
    // blank the other types' fields — otherwise an interval turned cron keeps its
    // interval and active window, and the panel (and `cockpit task list`) shows a
    // schedule the task no longer follows.
    if (typeof fields.type === "string") {
      const KEEP: Record<string, string[]> = {
        once: ["delayMinutes"],
        interval: ["intervalMinutes", "activeFrom", "activeTo"],
        cron: ["cron", "timeZone"],
      }
      const keep = KEEP[fields.type] ?? []
      for (const key of ["delayMinutes", "intervalMinutes", "activeFrom", "activeTo", "cron", "timeZone"]) {
        if (!keep.includes(key)) updatedFields[key] = undefined
      }
    }
    // startAt only means something on an interval task; anything else (or a
    // null / non-positive value) clears it, and the grid restarts from now.
    if ("startAt" in fields || "type" in fields) {
      updatedFields.startAt =
        fields.type === "interval" &&
        typeof fields.startAt === "number" &&
        fields.startAt > 0
          ? fields.startAt
          : undefined
    }
    if (fields.type === "once" && fields.delayMinutes) {
      updatedFields.nextFireTime =
        now + (fields.delayMinutes as number) * 60000
      updatedFields.completed = false
    } else if (fields.type === "interval" && fields.intervalMinutes) {
      updatedFields.nextFireTime = nextIntervalFire(
        (updatedFields.startAt as number | undefined) ?? now,
        fields.intervalMinutes as number,
        now
      )
    }
    updatedFields.paused = false
    return taskTimeZoneEff(fields.timeZone, fields.type).pipe(
      Effect.flatMap((timeZone) => updateTaskEff(id, "timeZone" in fields ? { ...updatedFields, timeZone } : updatedFields)),
      Effect.map((task) => ({ task, simpleSuccess: false }))
    )
  }
  // Unrecognised action. This used to fall through to `updateTask(id, fields)`
  // (arbitrary fields merged into whatever task `id` named) when fields were
  // present, and to a 200 `{task: null}` "success" when they weren't — so a
  // typo'd action silently did nothing while telling the caller it worked.
  return Effect.fail(
    new ValidationError({ field: "action", reason: `unrecognised: ${action}` })
  )
}
