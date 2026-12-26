/**
 * /api/terminal/aliases — P8+ migration
 */
import { writeAtomically } from "@cockpit/effect-runtime/server/fs"
import { isAliasMap, readGlobalAliases } from "../../terminal/globalAliases"
import { Effect } from "effect"
import { getGlobalAliasesPath } from "@cockpit/shared-utils"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { FSError, ValidationError } from "@cockpit/effect-core"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handler(() =>
  readGlobalAliases().pipe(Effect.map((aliases) => ok({ aliases })))
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as {
      aliases?: Record<string, string>
    }
    if (!isAliasMap(body?.aliases)) {
      return yield* Effect.fail(
        new ValidationError({ field: "aliases", reason: "expected an object mapping names to command strings" })
      )
    }
    const aliasesFilePath = getGlobalAliasesPath()
    yield* Effect.tryPromise({
      try: () => writeAtomically(aliasesFilePath, JSON.stringify(body.aliases, null, 2)),
      catch: (cause) =>
        new FSError({ path: aliasesFilePath, op: "write", cause }),
    })
    return ok({ success: true })
  })
)
