/**
 * /api/projects — the sidebar's project list.
 *
 * GET reads it. POST { changes } applies a window's changes, in order, to the list as it is
 * now (see projectList.ts); a whole list, as older pages send, is refused: it would undo
 * whatever was changed since that page read it.
 */
import { Effect } from "effect"
import { ValidationError } from "@cockpit/effect-core"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { isProjectListChange } from "../../../projectList"
import { ProjectService, ProjectServiceLive } from "../../effect/project"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handler(() =>
  Effect.gen(function* () {
    const service = yield* ProjectService
    return ok(yield* service.read)
  }).pipe(Effect.provide(ProjectServiceLive))
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const changes = ((yield* parseJsonRaw(req)) as { changes?: unknown } | null)?.changes
    if (!Array.isArray(changes) || !changes.length || !changes.every(isProjectListChange)) {
      return yield* Effect.fail(new ValidationError({ field: "changes", reason: "must be a list of project changes; reload the page if it is from an older version" }))
    }
    const service = yield* ProjectService
    yield* service.change(...changes)
    return ok({ success: true })
  }).pipe(Effect.provide(ProjectServiceLive))
)
