// Agent / Chat feature types
//
// Single source of truth for chat-specific types. Image types
// (ImageMediaType, ImageInfo, MessageImage) live in @cockpit/shared-utils
// since they're used by shared-ui's ImagePreview as well — re-exported
// here for callers that already import them from this package.

export type MessageRole = 'user' | 'assistant' | 'system';

export interface ToolCallInfo {
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: string;
  /**
   * Set when `result` is only a preview: history pages trim long results
   * (server compactToolResults) and this is the original's length. Read the full
   * text through useFullToolResult, never `result` directly, wherever it is shown.
   */
  resultLength?: number;
  isLoading?: boolean;
  /** The tool reported failure (tool_result `is_error`). Absent when the engine did not say. */
  isError?: boolean;
  /** Numeric exit code when the engine reports one structurally (Codex, Grok), or — on a
   *  trimmed history result — the one the server read off the full text. For a complete
   *  Claude / Pi result it lives in the text. Read through shared/resultFacts.ts. */
  exitCode?: number;
  /** Workflow tool: the run id (`wf_…`), set by the server on a trimmed history result.
   *  Read through shared/resultFacts.ts, never by matching `result`. */
  workflowRunId?: string;
  // Skill body loaded by this call (e.g. the Skill tool). Folded into the tool
  // call's expanded view instead of appearing as a separate user bubble.
  skillContent?: string;
  // The BACKGROUND TASK this call spawned (Agent/Task launch, backgrounded Bash).
  // Deliberately not folded into `isLoading`: an async launch resolves the tool call
  // in ~30ms and leaves the task running for minutes — see shared/subagentTask.ts.
  task?: ToolCallTask;
}

// Ordered text/tool skeleton of an assistant turn — defined in shared/ because
// the history parsers (server) build it too. Re-exported here so client callers
// keep a single import site for chat types.
import type { MessagePart } from '../shared/assistantText';
export type { MessagePart };
import type { UserQuestion } from '../shared/userQuestion';
import type { ToolCallTask, TaskStatus } from '../shared/subagentTask';
export type { ToolCallTask, TaskStatus };

// Re-export image types from shared-utils (single source of truth).
import type { ImageMediaType, ImageInfo, MessageImage } from '@cockpit/shared-utils';
export type { ImageMediaType, ImageInfo, MessageImage };

/** One `cockpit secret` / `cockpit ask` request shown as a card (see server/secretRequests.ts). */
export interface SecretRequest {
  id: string;
  prompt: string;
  /** The shell command line that asked; the value goes to its stdout. With `question.confirm`: the command to approve. */
  command?: string;
  /** Set for `cockpit ask` / `--confirm`: a question, not a secret. */
  question?: UserQuestion;
  /** Questions only: what the user answered. */
  answer?: string;
  status: 'pending' | 'submitted' | 'cancelled' | 'expired';
}

export interface ChatMessage {
  /** Only present on persisted main-session text bubbles. */
  messageRef?: string;
  sourceId?: string;
  sourceTaskId?: string;
  sourceRef?: import("../shared/historyReference").HistoryReference;
  id: string;
  role: MessageRole;
  content: string;
  images?: MessageImage[];  // Images in the message
  toolCalls?: ToolCallInfo[];
  isStreaming?: boolean;
  /** Raw terminal error from a stream or persisted error event, independent of answer text. */
  streamError?: string;
  timestamp?: string;  // Message creation time (ISO format)
  /** Persisted history notices can precede the user message of their turn. */
  turnUserId?: string;
  /** Persisted Codex task ownership and the number of human inputs it contains. */
  turnId?: string;
  turnUserCount?: number;
  /** Source task boundary, distinct from late tool/message timestamps. */
  turnStartedAt?: string;
  /** Transient viewer provenance, independent of the current bubble ID. */
  liveRunId?: string;
  liveInputId?: string;
  // Set on role:'system' rows — a harness event rendered as a muted one-line bar
  // (not a conversation bubble). `task-notification` shows the <summary> line;
  // `meta` covers skill image annotations / compact-summary notices.
  // `detail` is the full raw text (e.g. the complete <task-notification> block) —
  // shown in a modal when the one-line bar is clicked. `content` stays the summary.
  systemEvent?: { kind: 'task-notification' | 'meta'; status?: string; detail?: string };
  /** Live only: values the running agent asked the user for (`cockpit secret`). Carries the
   *  prompt and outcome, never the value; gone once the transcript replaces the live bubble. */
  secretRequests?: SecretRequest[];
  // #bg ephemeral ownership: which run created this LIVE `auto-*` bubble. The snapshot
  // replay is scoped to the current run, so the reconnect filter must only drop the current
  // run's own live bubbles — matching on this stops it from wiping a PRIOR run's continuation
  // bubbles (which the new run's snapshot will never rebuild). Absent on persisted/reloaded
  // messages (they carry real UUIDs and must never be filtered).
  runKey?: string;
  // Ordered text/tool skeleton of this turn (assistant rows only). Built by the
  // live reducer and the history parsers in lockstep with `content`; see
  // shared/assistantText.ts. `content` is derivable from it (deriveContent).
  parts?: MessagePart[];
  // Transient (never persisted): true when a tool_use has occurred since the
  // last text segment was appended to this assistant bubble, or (Codex) that
  // segment's message has completed. Either way the last segment is closed:
  // the bubble renders it as finished markdown. It is the ONE
  // segment-boundary decision, fed to both `content` (as joinAssistantText's
  // breakBefore) and `parts` (as appendTextPart's) so the two cannot disagree.
  // Maintained by the live reducer (applyStreamEvent) and the history parsers;
  // see shared/assistantText.ts.
  pendingTextBreak?: boolean;
}

export interface ChatSession {
  id: string | null;
  messages: ChatMessage[];
}

// Token usage info
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  totalCostUsd: number;
}

// Transient output token progress shown only while a run is active.
export interface LiveOutputTokens {
  outputTokens: number;
}

// One live background task (from SDK system/background_tasks_changed).
// Ambient/housekeeping entries are filtered out before this reaches the UI.
export interface BackgroundTaskInfo {
  task_id: string;
  description: string;
}

// Retry info (from SDK system/api_retry event)
export interface ApiRetryInfo {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  errorStatus?: number;
  error?: string;
}

// Rate limit info (from SDK rate_limit_event)
export interface RateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  overageStatus?: string;
  overageDisabledReason?: string;
  isUsingOverage?: boolean;
  surpassedThreshold?: number;
}

// Chat engine / model selection types — used by useChatStream, ChatPanel,
// MessageList, etc. Migrated here from useTabState so the types live with
// the agent feature instead of a generic tab-state hook.
export type ChatEngine = 'claude' | 'codex' | 'kimi' | 'ollama' | 'deepseek' | 'glm' | 'ark' | 'bailian' | 'grok' | 'agy';
/**
 * A model id for the API-key engines (deepseek, kimi, glm, ark). Deliberately a plain string, not a
 * union: the pickers fill their lists live from /api/<engine>/models, so any id the account
 * has can appear — including ones shipped after this release. There is no server-side
 * whitelist; an unknown id is rejected by the provider with its own message.
 */
export type EngineModelId = string;
export type ClaudeModelId = string;
export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultracode' | 'ultrathink';
export type CodexModelId = string;
export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

// There is deliberately no execution-mode type here. It used to be
// `ChatMode = 'sdk' | 'builtin'`, a per-tab choice offered on deepseek/kimi/glm. The loop is
// now implied by the engine — claude/codex run their vendor SDK, everything else runs the
// Built-in Agent — so a session has nothing to carry and the UI has nothing to lock.
