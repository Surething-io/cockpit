/**
 * POST /api/projects/star { cwd, starred } — star or unstar one open project.
 *
 * `cockpit project star / unstar` (PDR-0004). A path that is not in the list is a 400: a star belongs to
 * a sidebar entry, so there is nothing to mark. Already so is a success.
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
    const body = (yield* parseJsonRaw(req)) as { cwd?: string; starred?: boolean } | null
    const cwd = body?.cwd
    const starred = body?.starred
    if (typeof cwd !== "string" || !cwd) return yield* Effect.fail(new ValidationError({ field: "cwd", reason: "Missing cwd parameter" }))
    if (typeof starred !== "boolean") return yield* Effect.fail(new ValidationError({ field: "starred", reason: "must be true or false" }))
    const service = yield* ProjectService
    const changed = (yield* service.change({ type: starred ? "star" : "unstar", cwd })).length > 0
    if (!changed && !(yield* service.read).projects.some((p) => p.cwd === cwd)) {
      return yield* Effect.fail(new ValidationError({ field: "cwd", reason: `${cwd} is not an open project` }))
    }
    return ok({ cwd, starred, changed, link: buildProjectLink(cwd) })
  }).pipe(Effect.provide(ProjectServiceLive))
)
