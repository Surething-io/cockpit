/**
 * POST /api/projects/open { cwd } — put one project in the sidebar list.
 *
 * `cockpit project open` (PDR-0004). Every window is told and adds it to its own
 * copy, without leaving what it shows.
 */
import { Effect } from "effect"
import { ValidationError } from "@cockpit/effect-core"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { validateCwd } from "@cockpit/feature-explorer/server/files/shared"
import { ProjectService, ProjectServiceLive } from "../../effect/project"
import { buildProjectLink } from "@cockpit/shared-utils/sessionLink"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { cwd?: string } | null
    const checked = yield* Effect.promise(() => validateCwd(body?.cwd))
    if (!checked.ok) return yield* Effect.fail(new ValidationError({ field: "cwd", reason: checked.reason }))
    const cwd = checked.abs
    const service = yield* ProjectService
    const opened = (yield* service.change({ type: "open", cwd })).length > 0
    return ok({ cwd, opened, link: buildProjectLink(cwd) })
  }).pipe(Effect.provide(ProjectServiceLive))
)
