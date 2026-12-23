import { Effect } from "effect"
import { NotFoundError, ValidationError } from "@cockpit/effect-core"
import { BotRegistryService } from "@cockpit/effect-services"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { pickRegistered } from "@cockpit/shared-utils/registryRef"
import { buildFileLink } from "@cockpit/shared-utils/sessionLink"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Where a Bot is seen: its BOT.md in the Explorer. */
const linkOf = (dir: string) => buildFileLink(dir, "BOT.md")

export const GET = handler(() =>
  Effect.gen(function* () {
    const registry = yield* BotRegistryService
    return ok(yield* registry.list)
  })
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const registry = yield* BotRegistryService
    const body = (yield* parseJsonRaw(req)) as { path?: unknown }
    if (typeof body.path !== "string") {
      return yield* Effect.fail(new ValidationError({ field: "path", reason: "missing" }))
    }
    const added = yield* registry.add(body.path)
    if (!added.alreadyExists) yield* Effect.sync(() => announceResource("bots"))
    return ok({ ...added, link: linkOf(added.path) })
  })
)

/** DELETE ?ref= — unregister the Bot with this id, directory or name; its files stay. */
export const DELETE = handler((req) =>
  Effect.gen(function* () {
    const ref = new URL(req.url).searchParams.get("ref")
    if (!ref) return yield* Effect.fail(new ValidationError({ field: "ref", reason: "missing" }))
    const registry = yield* BotRegistryService
    const picked = pickRegistered(yield* registry.list, ref)
    if (picked.kind === "none") return yield* Effect.fail(new NotFoundError({ resource: "bot", id: ref }))
    if (picked.kind === "many") {
      return yield* Effect.fail(new ValidationError({ field: "ref", reason: `several Bots are named ${ref}; name one by its directory: ${picked.paths.join(", ")}` }))
    }
    const { id, path, name } = picked.entry
    yield* registry.remove(id)
    yield* Effect.sync(() => announceResource("bots"))
    return ok({ id, path, name, link: linkOf(path) })
  })
)
