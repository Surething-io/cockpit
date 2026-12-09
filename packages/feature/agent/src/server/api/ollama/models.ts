/**
 * /api/ollama/models — the installed model list, for the chat-header picker.
 *
 * The fetching itself lives in engines/ollamaCatalog so this route and the engine's model
 * resolution can never disagree about what exists. A failure stays an AgentError → 503,
 * which is the status the picker's auto-start flow keys on (client/effect/agentClient.ts).
 */
import { Effect } from "effect"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { AgentError, ValidationError } from "@cockpit/effect-core"
import { listOllamaModels } from "../../engines/ollamaCatalog"
import { readOllamaCatalogTraits } from "../../../effect/ollamaMetadata"
import { OLLAMA_TRAITS_BATCH_SIZE, type OllamaModelTraitRow } from "../../../shared/piThinking"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handler(() =>
  Effect.gen(function* () {
    const catalog = yield* Effect.promise(() => listOllamaModels())
    if (!catalog.ok) {
      return yield* Effect.fail(
        new AgentError({
          provider: "ollama",
          kind: "protocol",
          // `cause` carries the wire `error` string (next.ts extractErrorMessage) — the
          // reason is written for a human, so pass it through unchanged.
          cause: new Error(catalog.reason),
        })
      )
    }
    return ok({ models: catalog.models })
  })
)

// Optional metadata is requested in bounded batches after the list is usable.
export const POST = handler((request) => Effect.gen(function* () {
  const body = (yield* parseJsonRaw(request)) as { models?: unknown } | null
  const ids = body?.models
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > OLLAMA_TRAITS_BATCH_SIZE ||
    !ids.every((id): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 512)) {
    return yield* Effect.fail(new ValidationError({ field: "models", reason: `Expected 1–${OLLAMA_TRAITS_BATCH_SIZE} Ollama model names` }))
  }
  const names = [...new Set(ids)]
  const traits = yield* readOllamaCatalogTraits(names, request.signal)
  return ok({ models: names.map((name, index): OllamaModelTraitRow => ({ name, ...traits[index] })) })
}))
