/**
 * /api/scheduled-tasks — P8+ migration (GET/POST/PATCH/DELETE)
 *
 * P8+ follow-up: the ~80 lines of Effect.tryPromise + if/else dispatch inside
 * the route handler are replaced by calls to the Effect facade in
 * `effect/scheduledTasksApi.ts`; the handler body now only does body parsing,
 * field validation, and the ok() exit.
 */
import { existsSync } from "fs"
import { isAbsolute } from "path"
import { randomUUID } from "crypto"
import { Effect } from "effect"
import { taskLink, OWN_SESSION_TAB_ID } from "../taskLink"
import {
  SCHEDULABLE_ENGINES,
  getNextCronTime,
  nextIntervalFire,
  type ScheduledTask,
} from "../scheduledTasks"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { ValidationError } from "@cockpit/effect-core"
import { DelegationService } from "@cockpit/effect-services"
import { sessionCwd } from "./sessions/sessionCwd"
import type { RawPatchRequest } from "../../contract/scheduledTasks"
import {
  getTasksEff,
  getTasksAndUnreadEff,
  addTaskEff,
  taskTimeZoneEff,
  deleteTaskEff,
  dispatchPatchEff,
} from "../../effect/scheduledTasksApi"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * A task carries its instruction EITHER inline (`message`) OR by reference
 * (`taskFile`, an absolute path the agent reads at fire time) — never both, so
 * neither the panel nor the dispatcher has to guess which one wins.
 *
 * The taskFile is checked for existence here rather than only at fire time so a
 * typo'd path fails while the user is still looking at the dialog. Existence is
 * re-checked before every dispatch too (sendChatMessageEff): the file can be moved
 * or deleted long after the task was created. No extension check — a task
 * description in .txt or with no suffix is just as valid as one in .md.
 */
const validateTaskSourceEff = (
  message: string | undefined,
  taskFile: string | undefined
): Effect.Effect<{ message: string; taskFile?: string }, ValidationError> =>
  Effect.gen(function* () {
    const msg = message?.trim() ?? ""
    const file = taskFile?.trim() ?? ""
    if (!msg && !file) {
      return yield* Effect.fail(
        new ValidationError({ field: "message|taskFile", reason: "missing" })
      )
    }
    if (!file) return { message: msg }
    if (!isAbsolute(file)) {
      return yield* Effect.fail(
        new ValidationError({ field: "taskFile", reason: "must be absolute" })
      )
    }
    if (!existsSync(file)) {
      return yield* Effect.fail(
        new ValidationError({
          field: "taskFile",
          reason: "File does not exist or cannot be read",
        })
      )
    }
    // taskFile wins outright: message is blanked so no stale text lingers behind it.
    return { message: "", taskFile: file }
  })

const linkOfTaskEff = (id: unknown) =>
  typeof id !== "string"
    ? Effect.succeed(undefined)
    : getTasksEff.pipe(
        Effect.map((tasks) => {
          const task = tasks.find((t) => t.id === id)
          return task ? taskLink(task) : undefined
        }),
        Effect.orElseSucceed(() => undefined),
      )

export const GET = handler((req) =>
  Effect.gen(function* () {
    if (new URL(req.url).searchParams.get("readBoundary") === "1") {
      return Response.json({ readBefore: Date.now() }, { headers: { "Cache-Control": "no-store" } })
    }
    const result = yield* getTasksAndUnreadEff
    return ok(result)
  })
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as {
      cwd?: string
      tabId?: string
      sessionId?: string
      engine?: string
      model?: string
      language?: string
      message?: string
      taskFile?: string
      type?: "once" | "interval" | "cron"
      delayMinutes?: number
      intervalMinutes?: number
      activeFrom?: string
      activeTo?: string
      startAt?: number | null
      cron?: string
      timeZone?: string
      /** Start the task's session with "No history context" on (not stored on the task). */
      noHistory?: boolean
    }
    if (body.noHistory !== undefined && typeof body.noHistory !== "boolean") {
      return yield* Effect.fail(new ValidationError({ field: "noHistory", reason: "expected a boolean" }))
    }
    const {
      cwd,
      tabId,
      sessionId,
      engine,
      model,
      language,
      message,
      taskFile,
      type,
      delayMinutes,
      intervalMinutes,
      activeFrom,
      activeTo,
      startAt: rawStartAt,
      cron,
    } = body
    if (!cwd || !type) {
      return yield* Effect.fail(
        new ValidationError({
          field: "cwd|type",
          reason: "missing",
        })
      )
    }
    // No session: the task runs in one of its own (PDR-0004 — a caller outside
    // a chat tab, e.g. `cockpit task add`). The id names no session yet, so the
    // first fire starts a fresh one and binds the task to it (the same path a
    // resume target that went missing takes). With no session to inherit an
    // engine from, the caller has to name one.
    if (!sessionId && !engine) {
      return yield* Effect.fail(
        new ValidationError({
          field: "engine",
          reason: `required when the task has no session; one of ${SCHEDULABLE_ENGINES.join(", ")}`,
        })
      )
    }
    // message and taskFile are mutually exclusive: exactly one carries the task.
    const validated = yield* validateTaskSourceEff(message, taskFile)
    // Safety net: engine must be one sendChatMessageEff knows how to dispatch
    // (all current ChatEngine values; rejects only unknown/future ids).
    if (engine && !SCHEDULABLE_ENGINES.includes(engine)) {
      return yield* Effect.fail(
        new ValidationError({
          field: "engine",
          reason: `unknown engine '${engine}'`,
        })
      )
    }

    const timeZone = yield* taskTimeZoneEff(body.timeZone, type)
    const now = Date.now()
    const startAt =
      type === "interval" && typeof rawStartAt === "number" && rawStartAt > 0
        ? rawStartAt
        : undefined
    let nextFireTime: number
    if (type === "once" && delayMinutes && Number.isFinite(delayMinutes) && delayMinutes > 0) {
      nextFireTime = now + delayMinutes * 60000
    } else if (type === "interval" && intervalMinutes && Number.isFinite(intervalMinutes) && intervalMinutes > 0) {
      nextFireTime = startAt
        ? nextIntervalFire(startAt, intervalMinutes, now)
        : now + intervalMinutes * 60000
    } else if (type === "cron" && typeof cron === "string" && cron.trim()) {
      nextFireTime = getNextCronTime(cron, new Date(now), timeZone)
      if (!nextFireTime) return yield* Effect.fail(new ValidationError({ field: "cron", reason: "Invalid cron schedule" }))
    } else {
      return yield* Effect.fail(
        new ValidationError({
          field: "type|timeConfig",
          reason: "Invalid type or missing time config",
        })
      )
    }

    const task: Omit<ScheduledTask, "port"> = {
      id: `task-${now}-${Math.random().toString(36).slice(2, 8)}`,
      cwd,
      tabId: tabId || OWN_SESSION_TAB_ID,
      sessionId: sessionId || randomUUID(),
      engine,
      // The first run's model; the session's own record wins once it has one (taskRunModel).
      model: typeof model === "string" && model.trim() ? model.trim() : undefined,
      language,
      message: validated.message,
      taskFile: validated.taskFile,
      type,
      delayMinutes: type === "once" ? delayMinutes : undefined,
      intervalMinutes: type === "interval" ? intervalMinutes : undefined,
      activeFrom: type === "interval" ? activeFrom : undefined,
      activeTo: type === "interval" ? activeTo : undefined,
      startAt,
      cron: type === "cron" ? cron : undefined,
      timeZone,
      nextFireTime,
      paused: false,
      createdAt: now,
    }
    const created = yield* addTaskEff(task, { noHistory: body.noHistory })
    return ok({ task: created, link: taskLink(created) })
  })
)

/**
 * Moving a task onto an existing session: the session is the container its runs
 * land in, and it brings its project and engine — looked up here, never taken
 * from the caller. A `cwd` given only disambiguates an id found in several
 * projects (sessionCwd).
 */
const rebindTargetEff = (body: RawPatchRequest) =>
  Effect.gen(function* () {
    const fields = body.fields as Record<string, unknown> | undefined
    if (body.action !== "update" || !fields || typeof fields.sessionId !== "string" || !fields.sessionId) {
      return body
    }
    const cwd = yield* sessionCwd(fields.sessionId, typeof fields.cwd === "string" ? fields.cwd : null)
    const report = yield* (yield* DelegationService).status(cwd, fields.sessionId)
    if (!report.engine) {
      return yield* Effect.fail(new ValidationError({ field: "sessionId", reason: "cannot tell which engine this session runs on" }))
    }
    return { ...body, fields: { ...fields, cwd, engine: report.engine } }
  })

export const PATCH = handler((req) =>
  Effect.gen(function* () {
    // No `id` gate here: whether `id` is required depends on the action, so
    // dispatchPatchEff validates it per-branch.
    const body = yield* rebindTargetEff((yield* parseJsonRaw(req)) as RawPatchRequest)
    const result = yield* dispatchPatchEff(body)
    const link = yield* linkOfTaskEff(body.id)
    if (result.simpleSuccess) return ok({ success: true, ...(link ? { link } : {}) })
    return ok({ task: result.task, ...(link ? { link } : {}) })
  })
)

export const DELETE = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { id?: string }
    if (!body.id) {
      return yield* Effect.fail(
        new ValidationError({ field: "id", reason: "missing" })
      )
    }
    // Read before it is gone: the link is where its work stays visible.
    const link = yield* linkOfTaskEff(body.id)
    yield* deleteTaskEff(body.id)
    return ok({ success: true, ...(link ? { link } : {}) })
  })
)
