/**
 * AgentServiceLive — provider routing layer.
 *
 * Dispatches by req.provider to the claudeSdk / ollama adapters.
 *
 * Retry policy: applies agentRetry for AgentError with kind = rate-limit /
 * timeout / unknown. protocol / auth errors are not retried and propagate to
 * the caller.
 */
import { Effect, Layer, Schedule, Stream } from "effect"
import { AgentError, agentRetry } from "@cockpit/effect-core"
import {
  AgentService,
  type AgentRequest,
  type AgentResponse,
  type AgentChunk,
} from "@cockpit/effect-services"
import { claudeChat, claudeStream } from "./claudeSdkAdapter"
import { ollamaChat, ollamaStream } from "./ollamaAdapter"

// Only transient errors are retried
const retryableKinds = new Set<AgentError["kind"]>([
  "rate-limit",
  "timeout",
  "unknown",
])

const isRetryable = (e: AgentError): boolean => retryableKinds.has(e.kind)

// Wrap policy: apply agentRetry when retryable, otherwise fail immediately
const withAgentRetry = <A>(
  effect: Effect.Effect<A, AgentError>
): Effect.Effect<A, AgentError> =>
  effect.pipe(
    Effect.retry({
      schedule: agentRetry as unknown as Schedule.Schedule<unknown, AgentError>,
      while: (e) => isRetryable(e),
    })
  )

const dispatchChat = (
  req: AgentRequest
): Effect.Effect<AgentResponse, AgentError> => {
  switch (req.provider) {
    case "grok":
      return Effect.fail(new AgentError({ provider: "grok", kind: "unsupported-engine", cause: "Use the Grok ACP chat engine" }))
    case "agy":
      return Effect.fail(new AgentError({ provider: "agy", kind: "unsupported-engine", cause: "Use the Antigravity ACP chat engine" }))
    case "ollama":
      return ollamaChat(req)
    case "claude":
    case "codex":
    case "kimi":
    case "deepseek":
    case "glm":
      return claudeChat(req)
    case "ark":
    case "bailian":
      return Effect.fail(piOnly(req.provider))
  }
}

/**
 * Coding-plan gateways run only on the Pi runtime (/api/chat/<engine>), which reads their
 * saved key and audited model table. This service's SDK path would do neither.
 */
const piOnly = (provider: "ark" | "bailian") =>
  new AgentError({ provider, kind: "unsupported-engine", cause: `Use the ${provider} chat engine (Pi runtime)` })

const dispatchStream = (
  req: AgentRequest
): Stream.Stream<AgentChunk, AgentError> => {
  switch (req.provider) {
    case "grok":
      return Stream.fail(new AgentError({ provider: "grok", kind: "unsupported-engine", cause: "Use the Grok ACP chat engine" }))
    case "agy":
      return Stream.fail(new AgentError({ provider: "agy", kind: "unsupported-engine", cause: "Use the Antigravity ACP chat engine" }))
    case "ollama":
      return ollamaStream(req)
    case "claude":
    case "codex":
    case "kimi":
    case "deepseek":
    case "glm":
      return claudeStream(req)
    case "ark":
    case "bailian":
      return Stream.fail(piOnly(req.provider))
  }
}

export const AgentServiceLive = Layer.succeed(
  AgentService,
  AgentService.of({
    chat: (req) => withAgentRetry(dispatchChat(req)),
    stream: (req) => dispatchStream(req), // Streaming is excluded from retry (mid-stream retry would drop already-emitted content)
  })
)
