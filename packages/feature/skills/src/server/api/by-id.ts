/**
 * /api/skills/[id] — P8+ migration (DELETE)
 *
 * Uses `dynamicHandler`, which supports the Next.js (req, ctx) signature the
 * old BACKLOG note was waiting on. The hand-rolled wrapping it replaced
 * serialised the whole error object as `{ error: <object> }`, which renders as
 * '[object Object]' client side — see effect-runtime/next.ts.
 */
import { Effect } from "effect"
import { dynamicHandler, ok } from "@cockpit/effect-runtime/server"
import { FSError, NotFoundError, ValidationError } from "@cockpit/effect-core"
import { removeSkill } from "../lib/skillRegistry"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const DELETE = dynamicHandler<
  { id: string },
  ValidationError | FSError | NotFoundError
>((_req, { id }) =>
  Effect.gen(function* () {
    if (!id) {
      return yield* Effect.fail(
        new ValidationError({ field: "id", reason: "missing" })
      )
    }
    yield* removeSkill(id)
    return ok({ success: true })
  })
)
