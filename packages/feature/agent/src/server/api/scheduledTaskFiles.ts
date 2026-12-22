/**
 * /api/scheduled-tasks/files — the folder of a task's prompt file, for the
 * Tasks board's Files tab.
 *
 *   GET ?id=<taskId>              → { dir, files: [{ path, size }], truncated }
 *   GET ?id=<taskId>&path=<rel>   → { path, kind, content?, size }
 *
 * The folder is the one holding the task's `taskFile` (for a `/task` folder,
 * the task itself), looked up from the scheduler — never taken from the
 * client; reads are confined to it (@cockpit/shared-utils/dirFiles). Same
 * shape as /api/bots/files, so the board renders it with the same component.
 * A task that sends a message has no folder: 404.
 */
import { Effect } from "effect"
import { FSError, NotFoundError, ValidationError } from "@cockpit/effect-core"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { listDirFiles, readFileWithin } from "@cockpit/shared-utils/dirFiles"
import { getTasksEff } from "../../effect/scheduledTasksApi"
import { taskFolder } from "../scheduledTasks"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handler((req) =>
  Effect.gen(function* () {
    const params = new URL(req.url).searchParams
    const id = params.get("id")
    if (!id) return yield* Effect.fail(new ValidationError({ field: "id", reason: "missing" }))
    const task = (yield* getTasksEff).find((t) => t.id === id)
    if (!task?.taskFile) return yield* Effect.fail(new NotFoundError({ resource: "task folder", id }))
    const { dir } = taskFolder(task.taskFile)

    const rel = params.get("path")
    if (rel === null) {
      const listing = yield* Effect.tryPromise({
        try: () => listDirFiles(dir),
        catch: (cause) => new FSError({ path: dir, op: "read", cause }),
      })
      return ok({ dir, ...listing })
    }

    const read = yield* Effect.tryPromise({
      try: () => readFileWithin(dir, rel),
      catch: (cause) => new FSError({ path: dir, op: "read", cause }),
    })
    if (read.kind === "outside") return yield* Effect.fail(new ValidationError({ field: "path", reason: "outside task folder" }))
    if (read.kind === "missing") return yield* Effect.fail(new NotFoundError({ resource: "file", id: rel }))
    return ok({ path: rel, ...read })
  }),
)
