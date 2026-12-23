/**
 * POST /api/projects/close { cwd } — take one project out of the sidebar list.
 *
 * `cockpit project close` (PDR-0004). Files, sessions and running turns are not
 * touched. The directory need not exist any more: that is a reason to close it.
 * A path that is not in the list is a 400, never a silent success. See ../open.
 */
import { Effect } from "effect"
import { ValidationError } from "@cockpit/effect-core"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { ProjectService, ProjectServiceLive } from "../../effect/project"
import { buildProjectLink } from "@cockpit/shared-utils/sessionLink"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { cwd?: string } | null
    const cwd = body?.cwd
    if (typeof cwd !== "string" || !cwd) return yield* Effect.fail(new ValidationError({ field: "cwd", reason: "Missing cwd parameter" }))
    const service = yield* ProjectService
    if (!(yield* service.change({ type: "close", cwd })).length) {
      return yield* Effect.fail(new ValidationError({ field: "cwd", reason: `${cwd} is not an open project` }))
    }
    // The link opens the project again.
    return ok({ cwd, closed: true, link: buildProjectLink(cwd) })
  }).pipe(Effect.provide(ProjectServiceLive))
)
