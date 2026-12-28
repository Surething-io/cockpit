/**
 * Client-side agent IO — Effect wrappers
 *
 * Wraps the ~15 fetch call sites across 7 agent-domain UI components
 * (Chat / ChatInput / OllamaModelPicker / EngineConfigPicker / TokenStatsModal /
 * ProjectSessionsModal / MessageBubble).
 *
 * Complements scheduledTasksClient.ts: this file covers chat-adjacent IO for
 * session / skills / bash / ollama / settings / file / claude-stats endpoints.
 */
import { Data, Effect, Option, Stream } from "effect"
import type { GlobalSessionInfo, SessionPullRequest } from "../../shared/sessionDto"
import { AppError, forgetInFlight, shareInFlight } from "@cockpit/effect-core"
import { notifyInstructionsChanged, onInstructionsChanged } from "@cockpit/shared-api"
import type { ChatEngine } from '../types'
import type { ContextSnapshot, ContextSummary } from '../../shared/contextSnapshot'
import { OLLAMA_TRAITS_BATCH_SIZE, type OllamaModelTraitRow, type OllamaModelTraits, type PiThinkingOptions } from '../../shared/piThinking'

/** Deliver input through the selected engine, including when its previous run just ended. */
export const injectChatMessage = (engine: ChatEngine | undefined, body: Record<string, unknown>): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(engine && engine !== 'claude' ? `/api/chat/${engine}` : '/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        const failure = await response.json() as { error?: string };
        throw new Error(failure.error ?? `HTTP ${response.status}`);
      }
    },
    catch: (cause) => new AppError({ message: cause instanceof Error ? cause.message : 'Cannot deliver chat input', cause }),
  });

/** A session's queued messages as the server shows them (server/sessionQueue.ts). */
export interface ChatQueueView {
  sessionId: string;
  /** Earlier keys of the same session (e.g. the provisional run id a new chat started under). */
  aliases: string[];
  cwd: string;
  /** Grows with every change, across server restarts too; keep the newest view seen. */
  revision: number;
  items: Array<{ id: string; text: string; imageCount: number; engine: string }>;
  paused: { reason: 'stopped' | 'error' | 'plan' | 'dispatch'; error?: string } | null;
}

export type ChatQueueEdit =
  | { action: 'remove'; id: string }
  | { action: 'update'; id: string; text: string }
  | { action: 'reorder'; ids: string[] }
  | { action: 'resume' }
  | { action: 'clear' };

/** One message to queue: its own id (a retry with it adds nothing), text, images, turn params. */
export interface ChatQueueMessage {
  id: string;
  text: string;
  engine: string;
  images?: Array<{ type: 'base64'; media_type: string; data: string }>;
  params: Record<string, unknown>;
}

/**
 * A queue request failed. `refused`: the server answered and did not take it, so the
 * caller may hand the text back. Otherwise the outcome is unknown — it may well have been
 * queued — and handing the text back would invite a second copy.
 */
export class ChatQueueError extends Data.TaggedError("ChatQueueError")<{
  readonly message: string
  readonly refused: boolean
  readonly cause?: unknown
}> {}

const postQueue = (body: Record<string, unknown>): Effect.Effect<ChatQueueView, ChatQueueError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch('/api/chat/queue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({})) as { queue?: ChatQueueView; error?: string };
      // A 4xx is the server's answer (not taken); a 5xx may have failed after the change.
      if (!response.ok) throw new ChatQueueError({ message: payload.error ?? `HTTP ${response.status}`, refused: response.status < 500 });
      if (!payload.queue) throw new ChatQueueError({ message: 'Malformed queue response', refused: false });
      return payload.queue;
    },
    catch: (cause) => cause instanceof ChatQueueError
      ? cause
      : new ChatQueueError({ message: cause instanceof Error ? cause.message : 'Cannot reach the queue', refused: false, cause }),
  });

/**
 * Append messages to a session's queue. `key` is the session id, or the live run's
 * provisional id while a new session has none. `afterLiveRun`: queued behind the run
 * that is live now — if it has already ended by arrival, its outcome decides.
 */
export const enqueueChatMessages = (key: string, cwd: string | undefined, messages: ChatQueueMessage[], afterLiveRun: boolean) =>
  postQueue({ key, cwd: cwd ?? '', messages, afterLiveRun });

export const editChatQueue = (sessionId: string, edit: ChatQueueEdit) => postQueue({ sessionId, edit });

export const loadChatQueue = (sessionId: string): Effect.Effect<ChatQueueView, AppError> =>
  httpJson<{ queue: ChatQueueView }>(`/api/chat/queue?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
    .pipe(Effect.map((body) => body.queue));

// ─────────────────────────────────────────────────────────
// HTTP primitives
// ─────────────────────────────────────────────────────────

const httpJson = <A>(
  url: string,
  init?: RequestInit
): Effect.Effect<A, AppError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(url, { ...init, signal: init?.signal ?? signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as A
    },
    catch: (cause) =>
      new AppError({
        message: `${init?.method ?? "GET"} ${url} failed`,
        cause,
      }),
  })

const httpPostJson = <A>(
  url: string,
  body: unknown
): Effect.Effect<A, AppError> =>
  httpJson<A>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

export const stopChat = (body: { sessionId?: string | null; runId?: string }): Effect.Effect<{ ok: boolean }, AppError> =>
  httpPostJson('/api/chat/stop', body)

/** A `cockpit secret` / `cockpit ask` board card: asked from outside any Cockpit run. */
export interface ExternalSecretCard {
  id: string;
  prompt: string;
  command?: string;
  question?: import('../../shared/userQuestion').UserQuestion;
  caller: string;
  at: number;
  expiresAt: number;
}

/** The board cards waiting for an answer (GET /api/secret/pending). */
export const loadExternalSecrets = (): Effect.Effect<ExternalSecretCard[], AppError> =>
  httpJson<{ requests: ExternalSecretCard[] }>('/api/secret/pending', { cache: 'no-store' })
    .pipe(Effect.map((body) => body.requests))

/** Answer a `cockpit secret` / `cockpit ask` request: a value to submit, or null to decline. */
export const answerSecretRequest = (secretId: string, value: string | null): Effect.Effect<{ ok: boolean }, AppError> =>
  httpPostJson('/api/secret/answer', value === null ? { secretId, cancel: true } : { secretId, value })

const httpPutJson = <A>(
  url: string,
  body: unknown
): Effect.Effect<A, AppError> =>
  httpJson<A>(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

// ─────────────────────────────────────────────────────────
// /api/project-state (slice: per-session engine + model)
// ─────────────────────────────────────────────────────────

/** The per-engine model maps (deepseekModels, kimiModels, …) come from the engine registry. */
export interface SessionEngineState extends EngineModelMaps {
  engines?: Record<string, string>
  ollamaModels?: Record<string, string>
  claudeModels?: Record<string, string>
  claudeEfforts?: Record<string, string>
  claudeFastModes?: Record<string, boolean>
  claudeThinkings?: Record<string, boolean>
  codexModels?: Record<string, string>
  codexReasoningEfforts?: Record<string, string>
  grokModels?: Record<string, string>
  grokReasoningEfforts?: Record<string, string>
  agyModels?: Record<string, string>
  agyReasoningEfforts?: Record<string, string>
}

export const loadSessionEngineState = (
  cwd: string
): Effect.Effect<SessionEngineState, AppError> =>
  httpJson<SessionEngineState>(`/api/project-state?cwd=${encodeURIComponent(cwd)}`)

/**
 * Merge per-session engine/model settings into the project's session.json without
 * touching its open-tab set. The POST handler UNIONS `sessions` and only removes ids
 * listed in `closedSessionIds`, and keeps activeSessionId / paneSessionIds when they are
 * omitted — so an empty `sessions` here changes nothing but the maps it carries. Used by
 * the mobile chat, which owns no desktop tabs but must still record what a session runs on.
 */
export const saveSessionEngineState = (
  cwd: string,
  maps: SessionEngineState
): Effect.Effect<unknown, AppError> =>
  httpPostJson('/api/project-state', { cwd, sessions: [], ...maps })

// ─────────────────────────────────────────────────────────
// /api/session/user-messages
// ─────────────────────────────────────────────────────────

/** One row of a session's user-message index. Mirrors UserMessageIndexEntry. */
export interface UserMessageIndexEntry {
  sourceRef?: import("../../shared/historyReference").HistoryReference;
  /** The bubble's `data-message-id` — what a jump queries the DOM for. */
  id: string
  /** Turn cursor: `fromTurnIndex` this to pull the message back on screen. */
  turnIndex: number
  timestamp?: string
  content: string
}

export interface UserMessageIndex {
  messages: UserMessageIndexEntry[]
  totalTurns: number
  sessionId: string
}

/**
 * Every human message of a session, independent of what the chat has paged in.
 *
 * `sessionId` must be the file currently on screen (`loadedSessionId`), not the
 * live one — see the note on the route's request body.
 */
export const loadUserMessageIndex = (
  cwd: string,
  sessionId: string
): Effect.Effect<UserMessageIndex, AppError> =>
  httpPostJson<UserMessageIndex>("/api/session/user-messages", { cwd, sessionId })

// ─────────────────────────────────────────────────────────
export const loadNativeModelDefaults = () =>
  shareInFlight('/api/native-model-defaults',
    httpJson<import('../../shared/nativeModelDefaults').NativeModelDefaults>('/api/native-model-defaults'));

// /api/settings (duplicated here to avoid an agent → workspace reverse dependency)
// ─────────────────────────────────────────────────────────

export const loadAgentSettings = <A = Record<string, unknown>>(): Effect.Effect<
  A,
  AppError
> =>
  // Every mounted Chat reads settings on mount; share the concurrent reads.
  shareInFlight("/api/settings", httpJson<A>("/api/settings"))

export const saveAgentSettings = (
  body: Record<string, unknown>
): Effect.Effect<unknown, AppError> =>
  httpPutJson("/api/settings", body).pipe(Effect.ensuring(Effect.sync(() => forgetInFlight("/api/settings"))))

// ─────────────────────────────────────────────────────────
// /api/<engine>/credentials + /api/<engine>/models — the API-key engines
// (deepseek, kimi, glm). Each is one key against one OpenAI-compatible endpoint, so
// the browser side of them is identical and parameterised by engine id.
//
// credentials GET returns only { hasKey, maskedKey }; the raw key comes back only
// from the explicit ?reveal=1 form (revealEngineApiKey), used by the picker's Copy
// button. PUT persists it (empty string clears). models is live rather than
// hardcoded — every lineup changes without a cockpit release — and requires a saved
// API key.
// ─────────────────────────────────────────────────────────

/** Engines configured by API key rather than by a local CLI login. */
export type { ApiKeyEngine } from "@cockpit/shared-utils/piEngines"
import type { ApiKeyEngine } from "@cockpit/shared-utils/piEngines"
import type { EngineModelMaps } from "@cockpit/shared-utils/piEngines"

export interface EngineCredentialsInfo {
  hasKey: boolean
  maskedKey: string
}

export interface EngineModelInfo {
  id: string
  /** Provider's display name when it reports one, else the picker shows the id. */
  label?: string
  /** Context window, shown next to the id when the provider reports one. */
  contextTokens?: number
  /** Default thinking effort, when the provider reports one. */
  effort?: string
}

export const loadEngineCredentials = (
  engine: ApiKeyEngine
): Effect.Effect<EngineCredentialsInfo, AppError> =>
  httpJson<EngineCredentialsInfo>(`/api/${engine}/credentials`)

/**
 * Same endpoint, asking for the plaintext. Kept a separate call so the plaintext
 * is fetched only where it is needed (copy to clipboard) instead of riding along
 * on every credentials load.
 */
export const revealEngineApiKey = (
  engine: ApiKeyEngine
): Effect.Effect<EngineCredentialsInfo & { apiKey: string }, AppError> =>
  httpJson<EngineCredentialsInfo & { apiKey: string }>(
    `/api/${engine}/credentials?reveal=1`
  )

export const saveEngineApiKey = (
  engine: ApiKeyEngine,
  apiKey: string
): Effect.Effect<EngineCredentialsInfo, AppError> =>
  httpPutJson<EngineCredentialsInfo>(`/api/${engine}/credentials`, { apiKey })

export const loadEngineModels = (
  engine: ApiKeyEngine
): Effect.Effect<{ models: EngineModelInfo[] }, AppError> =>
  httpJson<{ models: EngineModelInfo[] }>(`/api/${engine}/models`)

// /api/agy/models — read from the signed-in Antigravity account (`agy models`), which
// takes a second or two; concurrent pickers share one request.
export const loadAgyModels = (): Effect.Effect<import('../../shared/agyModels').AgyModelCatalog, AppError> =>
  shareInFlight("/api/agy/models", httpJson<import('../../shared/agyModels').AgyModelCatalog>("/api/agy/models"))

export const loadPiThinking = (
  engine: import('@cockpit/shared-utils/piEngines').PiEngine,
  model: string,
  cwd?: string,
  sessionId?: string | null,
): Effect.Effect<PiThinkingOptions, AppError> => {
  const query = new URLSearchParams({ engine, model, ...(cwd ? { cwd } : {}), ...(sessionId ? { sessionId } : {}) })
  return httpJson(`/api/pi/thinking?${query}`)
}

// ─────────────────────────────────────────────────────────
// /api/deepseek/balance — account balance, server-proxied (the raw key never
// reaches the browser). `isAvailable: false` is a successful response describing
// an unusable account, not a failure. `balances` can hold more than one currency.
// ─────────────────────────────────────────────────────────

export interface DeepseekBalanceEntry {
  currency: string
  totalBalance: string
}

export interface DeepseekBalanceInfo {
  isAvailable: boolean
  balances: DeepseekBalanceEntry[]
}

export const loadDeepseekBalance = (): Effect.Effect<
  DeepseekBalanceInfo,
  AppError
> => httpJson<DeepseekBalanceInfo>("/api/deepseek/balance")

// ─────────────────────────────────────────────────────────
// /api/<engine>/usage — remaining subscription allowance (kimi, glm), server-proxied.
// Not a balance: these are plans, so the answer is a LIST of windows (a plan cycle
// plus a rolling short one), each with its own remaining/limit and reset time.
// DeepSeek is deliberately not here — it sells prepaid credit, see loadDeepseekBalance.
// ─────────────────────────────────────────────────────────

/** Engines that report a plan allowance rather than a currency balance. */
export type QuotaEngine = "kimi" | "glm"

export interface EngineQuotaWindow {
  /** 'plan' for the subscription cycle, else a duration like '5h' / '1w'. */
  label: string
  limit: number | null
  remaining: number | null
  resetTime: string | null
}

export interface EngineQuotaInfo {
  /** Plan tier as the provider names it, e.g. 'TRIAL', 'lite'. May be ''. */
  tier: string
  windows: EngineQuotaWindow[]
}

export const loadEngineQuota = (
  engine: QuotaEngine
): Effect.Effect<EngineQuotaInfo, AppError> =>
  httpJson<EngineQuotaInfo>(`/api/${engine}/usage`)

// ─────────────────────────────────────────────────────────
// /api/ollama/config — Ollama connection config (baseUrl + apiKey), stored
// outside settings.json. GET returns the effective config (resolved values,
// masked key, per-field source); PUT { baseUrl?, apiKey? } merges — '' clears a
// field, omitted leaves it untouched.
// ─────────────────────────────────────────────────────────

export interface OllamaConfigInfo {
  baseUrl: string
  baseUrlSource: "file" | "env" | "default"
  hasKey: boolean
  maskedKey: string
  keySource: "file" | "env" | "default"
}

export const loadOllamaConfig = (): Effect.Effect<
  OllamaConfigInfo,
  AppError
> => httpJson<OllamaConfigInfo>("/api/ollama/config")

export const saveOllamaConfig = (patch: {
  baseUrl?: string
  apiKey?: string
}): Effect.Effect<OllamaConfigInfo, AppError> =>
  httpPutJson<OllamaConfigInfo>("/api/ollama/config", patch)

// ─────────────────────────────────────────────────────────
// /api/commands — builtin slash commands list.
// (Previously also merged project/global `.claude/commands/*.md` entries;
//  that convention is retired so the endpoint is now builtin-only and takes
//  no parameters.)
// ─────────────────────────────────────────────────────────

export const loadSlashCommands = <T = unknown>(): Effect.Effect<
  ReadonlyArray<T>,
  AppError
> => shareInFlight("/api/commands", httpJson<ReadonlyArray<T>>("/api/commands"))

// ─────────────────────────────────────────────────────────
// /api/skills
// ─────────────────────────────────────────────────────────

export interface SkillsResponse {
  skills?: ReadonlyArray<unknown>
  [key: string]: unknown
}

export const loadSkills = (): Effect.Effect<SkillsResponse, AppError> =>
  shareInFlight("/api/skills", httpJson<SkillsResponse>("/api/skills"))

// ─────────────────────────────────────────────────────────
// /api/bash — execute shell command via Bash tool
// ─────────────────────────────────────────────────────────

export interface BashResponse {
  stdout?: string
  stderr?: string
  exitCode?: number
  [key: string]: unknown
}

export const runBashCommand = (
  body: { command: string; cwd?: string; [key: string]: unknown }
): Effect.Effect<BashResponse, AppError> => httpPostJson("/api/bash", body)

// ─────────────────────────────────────────────────────────
// /api/session-by-path (used inside Chat.tsx; complements the helper inside useChatHistory)
// ─────────────────────────────────────────────────────────

export const querySessionByPath = (
  body: Record<string, unknown>
): Effect.Effect<Record<string, unknown> | null, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/session-by-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) return null
      return (await res.json()) as Record<string, unknown>
    },
    catch: (cause) =>
      new AppError({ message: "POST /api/session-by-path failed", cause }),
  })

// ─────────────────────────────────────────────────────────
// /api/session/:id/fork
// ─────────────────────────────────────────────────────────

export const forkSession = <A = { sessionId?: string }>(
  sessionId: string,
  body: Record<string, unknown>
): Effect.Effect<A, AppError> =>
  httpPostJson<A>(
    `/api/session/${encodeURIComponent(sessionId)}/fork`,
    body
  )

export const deleteSessionTurn = (
  sessionId: string,
  body: { cwd: string; messageUuid: string }
): Effect.Effect<{ success: boolean; deletedLineCount: number; recoveryDeletion?: import('../../shared/recoveryCopy').RecoveryDeletion }, AppError> =>
  httpJson(`/api/session/${encodeURIComponent(sessionId)}/turn`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

// ─────────────────────────────────────────────────────────
// /api/sessions/projects/:encodedPath (duplicated here; backend returns an Array directly)
// ─────────────────────────────────────────────────────────

export const loadSessionsByProject = <T = unknown>(
  encodedPath: string
): Effect.Effect<ReadonlyArray<T>, AppError> =>
  httpJson(`/api/sessions/projects/${encodeURIComponent(encodedPath)}`)

// ─────────────────────────────────────────────────────────
// /api/global-state (GET) — the full persisted recent-session list (up to 100).
// Backs the recent-sessions search panel; the sidebar dropdown still streams
// its top-15 view over /ws/global-state.
// ─────────────────────────────────────────────────────────

/** Field list: shared/sessionDto.ts (GlobalSessionInfo). */
export type RecentSessionInfo = GlobalSessionInfo

export const loadRecentSessions = (): Effect.Effect<
  ReadonlyArray<RecentSessionInfo>,
  AppError
> =>
  httpJson<{ sessions: RecentSessionInfo[] }>("/api/global-state").pipe(
    Effect.map((r) => r.sessions ?? [])
  )

// ─────────────────────────────────────────────────────────
// /api/ollama/{models,start}
// ─────────────────────────────────────────────────────────

export interface OllamaModelInfo extends OllamaModelTraits {
  name: string
  size: number
  parameter_size?: string
}

export interface OllamaModelsResponse {
  models?: readonly OllamaModelInfo[]
  error?: string
  [key: string]: unknown
}

/** Discriminated result: Ollama process not running (503) / not installed (404) / other failure each gets its own branch. */
export type OllamaModelsResult =
  | { _tag: "ok"; models: readonly OllamaModelInfo[] }
  // Needs to be started first. `reason` is the server's own sentence (which URL, what went
  // wrong); it is carried through the auto-start attempt so that if starting doesn't help,
  // the picker can say why instead of a generic "cannot fetch models".
  | { _tag: "not-running"; reason?: string }
  | { _tag: "not-installed"; message: string }
  | { _tag: "error"; message: string }

/** The installed models, without starting Ollama when it is not running. */
export const fetchOllamaModelsRaw = (): Effect.Effect<
  OllamaModelsResult,
  AppError
> =>
  Effect.tryPromise({
    try: async (signal): Promise<OllamaModelsResult> => {
      const res = await fetch("/api/ollama/models", { signal })
      const data = (await res.json().catch(() => ({}))) as OllamaModelsResponse
      if (res.status === 503) return { _tag: "not-running", ...(data.error && { reason: data.error }) }
      if (!res.ok) return { _tag: "error", message: data.error || "Failed to fetch models" }
      return { _tag: "ok", models: data.models ?? [] }
    },
    catch: (cause) =>
      new AppError({ message: "fetch ollama models failed", cause }),
  })

/** Publish each batch as it arrives, keeping at most one metadata request in flight. */
export const loadOllamaModelTraits = (names: readonly string[], onBatch: (models: readonly OllamaModelTraitRow[]) => void) => {
  const batches: string[][] = []
  for (let index = 0; index < names.length; index += OLLAMA_TRAITS_BATCH_SIZE) {
    batches.push(names.slice(index, index + OLLAMA_TRAITS_BATCH_SIZE))
  }
  return Effect.forEach(batches, (models) => httpPostJson<{ models: OllamaModelTraitRow[] }>("/api/ollama/models", { models }).pipe(
    Effect.map((response) => response.models ?? []),
    Effect.orElseSucceed(() => []),
    Effect.tap((rows) => Effect.sync(() => onBatch(rows))),
  ), { discard: true })
}

const startOllamaRaw = (): Effect.Effect<
  { _tag: "started" } | { _tag: "not-installed"; message: string } | { _tag: "error"; message: string },
  AppError
> =>
  Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch("/api/ollama/start", { method: "POST", signal })
      const data = (await res.json().catch(() => ({}))) as {
        message?: string
      }
      if (res.status === 404) {
        return {
          _tag: "not-installed" as const,
          message: data.message || "Ollama is not installed",
        }
      }
      if (!res.ok) return { _tag: "error" as const, message: "Failed to start Ollama" }
      return { _tag: "started" as const }
    },
    catch: (cause) =>
      new AppError({ message: "start ollama failed", cause }),
  })

/**
 * The model a new ollama chat should open on — the server's own answer (see
 * /api/ollama/default-model), not a guess assembled from the model list.
 *
 * Never fails: a tab is being seeded, and ollama being down is not a reason to refuse to
 * open one. The picker simply stays empty, and the real reason arrives with full context if
 * a message is actually sent.
 */
export const loadOllamaDefaultModel = (): Effect.Effect<string | undefined, never> =>
  Effect.promise(async () => {
    const res = await fetch("/api/ollama/default-model")
    if (!res.ok) return undefined
    const data = (await res.json()) as { model?: string }
    return data.model || undefined
  }).pipe(Effect.orElseSucceed(() => undefined))

/**
 * Full flow: fetch → 503 triggers start → fetch again.
 * Collapses the ~40 lines of nested if/await inside OllamaModelPicker into a single Effect.gen.
 */
export const loadOllamaModelsWithAutoStart = (
  onStarting?: () => void
): Effect.Effect<OllamaModelsResult, AppError> =>
  Effect.gen(function* () {
    const first = yield* fetchOllamaModelsRaw()
    if (first._tag !== "not-running") return first

    // 503 → attempt start
    if (onStarting) yield* Effect.sync(onStarting)
    const startResult = yield* startOllamaRaw()
    if (startResult._tag === "not-installed") {
      return { _tag: "not-installed" as const, message: startResult.message }
    }
    if (startResult._tag === "error") {
      return { _tag: "error" as const, message: startResult.message }
    }

    // Started → re-fetch
    const second = yield* fetchOllamaModelsRaw()
    if (second._tag === "not-running") {
      return {
        _tag: "error" as const,
        message: second.reason ?? first.reason ?? "Ollama started but cannot fetch models",
      }
    }
    return second
  })

// ─────────────────────────────────────────────────────────
// /api/file (read preview content and preserve actionable read errors)
// ─────────────────────────────────────────────────────────

export interface FileReadResponse {
  content?: string
  error?: string
}

export const readFileForPreview = (
  path: string
): Effect.Effect<FileReadResponse, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(`/api/file?path=${encodeURIComponent(path)}`)
      const data = await response.json() as FileReadResponse
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
      return data
    },
    catch: (cause) => new AppError({
      message: cause instanceof Error ? cause.message : 'Failed to read file',
      cause,
    }),
  })

// ─────────────────────────────────────────────────────────
// /api/claude-stats (token usage)
// ─────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────
// /api/session-context — per-session context breakdown (context inspector)
// ─────────────────────────────────────────────────────────

export const loadSessionContext = (cwd: string, sessionId: string): Effect.Effect<ContextSnapshot, AppError> =>
  httpPostJson<ContextSnapshot>('/api/session-context', { cwd, sessionId })

/** Figures only (window size for the token bar); no categories or item contents. */
export const loadSessionContextSummary = (cwd: string, sessionId: string): Effect.Effect<ContextSummary, AppError> =>
  httpPostJson<ContextSummary>('/api/session-context', { cwd, sessionId, summary: true })

// /api/session-pull-requests — the PRs one session opened (chip row in the chat)
export const loadSessionPullRequests = (cwd: string, sessionId: string): Effect.Effect<SessionPullRequest[], AppError> =>
  httpPostJson<{ pullRequests: SessionPullRequest[] }>('/api/session-pull-requests', { cwd, sessionId }).pipe(
    Effect.map((body) => body.pullRequests),
  )

export const loadClaudeStats = <A = Record<string, unknown>>(): Effect.Effect<A, AppError> =>
  httpJson('/api/claude-stats')

// ─────────────────────────────────────────────────────────
// /api/instructions/config — chat input quick instructions (GET scope=global / cwd=, POST full tree)
// ─────────────────────────────────────────────────────────

/** One instruction. `text` is what gets sent; `id` exists only to key and address
 *  the row (React key, open editor, drag target) and is never displayed. */
export interface InstructionItem {
  id: string
  text: string
}

/** A named folder of instructions, opened as a flyout beside the popover.
 *  One level only — groups never contain groups. */
export interface InstructionGroup {
  id: string
  name: string
  items: InstructionItem[]
}

/** Root level is mixed: loose instructions sit beside groups. */
export type InstructionNode = InstructionItem | InstructionGroup

/** Told apart by `items`, matching the server's own discriminator — no `type`
 *  tag to keep in sync, and it survives a hand-edited instructions.json. */
export const isInstructionGroup = (node: InstructionNode): node is InstructionGroup =>
  Array.isArray((node as InstructionGroup).items)

export interface InstructionsConfigResponse {
  instructions?: InstructionNode[]
}

/** Global scope: ?scope=global */
export const loadGlobalInstructionsConfig = (): Effect.Effect<
  InstructionsConfigResponse,
  AppError
> => httpJson("/api/instructions/config?scope=global", { cache: "no-store" })

/** Project scope: ?cwd=... */
export const loadProjectInstructionsConfig = (
  cwd: string
): Effect.Effect<InstructionsConfigResponse, AppError> =>
  httpJson(`/api/instructions/config?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" })

/** The initial read and every save notification share one latest-only read lifecycle. */
export function watchInstructionsConfig(cwd?: string) {
  const changes = Stream.asyncPush<void>((emit) => Effect.acquireRelease(
    Effect.sync(() => {
      const unsubscribe = onInstructionsChanged(() => { emit.single(undefined) })
      emit.single(undefined)
      return unsubscribe
    }),
    (unsubscribe) => Effect.sync(unsubscribe),
  ), { bufferSize: 1, strategy: "sliding" })

  const read = Effect.all({
    global: Effect.option(loadGlobalInstructionsConfig()),
    project: cwd ? Effect.option(loadProjectInstructionsConfig(cwd)) : Effect.succeed(Option.none()),
  }, { concurrency: "unbounded" })
  return changes.pipe(
    Stream.flatMap(() => Stream.fromEffect(read), { switch: true }),
    Stream.scan({ cwd, global: [] as InstructionNode[], project: [] as InstructionNode[] }, (previous, result) => ({
      cwd,
      global: Option.match(result.global, { onSome: (value) => value.instructions ?? [], onNone: () => previous.global }),
      project: Option.match(result.project, { onSome: (value) => value.instructions ?? [], onNone: () => previous.project }),
    })),
  )
}

/**
 * Returns the tree as actually PERSISTED — the server normalizes on write
 * (trims, drops empties, collapses duplicates per scope, issues ids), so
 * callers must adopt this instead of keeping their optimistic tree. In
 * particular a newly added row's real id only exists in this response.
 */
export const saveInstructionsConfig = (
  body: { cwd?: string; scope?: "global"; instructions: InstructionNode[] }
): Effect.Effect<InstructionsConfigResponse & { success?: boolean }, AppError> =>
  httpPostJson<InstructionsConfigResponse & { success?: boolean }>("/api/instructions/config", body).pipe(
    Effect.tap(() => Effect.sync(notifyInstructionsChanged)),
  )
