// Shared contracts for the engine dispatch subsystem. Pure types — no runtime code,
// so importing them never creates an engines↔engines or api→engines coupling.

export interface ImageData {
  type: 'base64';
  media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
}

/** Parsed dispatch input — the union of fields the HTTP route and the scheduled-task
 *  manager both supply. The scheduler omits request-only fields and passes no `request`. */
export interface DispatchParams {
  prompt?: unknown;
  sessionId?: string;
  runId?: string;
  images?: ImageData[];
  cwd?: string;
  language?: string;
  engine?: string;
  model?: string;
  claudeEffort?: string;
  claudeFastMode?: boolean;
  claudeThinking?: boolean;
  codexReasoningEffort?: string;
  grokReasoningEffort?: string;
  agyReasoningEffort?: string;
  piThinkingLevel?: import('../../shared/piThinking').PiThinkingLevel;
  // claude-only (other runners ignore)
  permissionMode?: string;
  // Send ONLY this turn to the model, no prior messages — each user message becomes an
  // independent task. The transcript is still read/written either way, so the UI history
  // stays continuous; this only affects what the model is given.
  //
  // Honored by two different mechanisms:
  //  - Pi providers filter prior messages through a context extension.
  //  - claude stashes the transcript for the turn, because its history
  //    IS the provider session and the only lever is whether that file is there
  //    (shared/noHistoryTranscript.ts).
  //  - codex stashes the rollout and leaves a session_meta-only stub for the resumed turn
  //    (shared/noHistoryRollout.ts).
  noHistory?: boolean;
  // Brand-new session with a caller-chosen id (session delegation). Unlike `sessionId`, which
  // means "resume this existing session", this names the session about to be created so the
  // caller can link to it before the engine starts. claude passes it to the SDK `sessionId`
  // option; built-in engines already use `runId` as the session id; codex assigns its own.
  newSessionId?: string;
  // Deliver this message into the session's live run instead of starting a new one (the user
  // typed while a turn was streaming, or while the run stays resident for background tasks).
  // Opt-in, so an in-process caller such as the scheduler never lands in a run it did not start.
  inject?: boolean;
  // codex-only: predict the user's next prompt after a completed turn (engines/codexSuggestion.ts).
  // Opt-in, sent by the browser chat alone, so scheduled tasks and delegations never pay for it.
  promptSuggestions?: boolean;
  // Messages to run after this turn, one per finished turn (server/sessionQueue.ts). Untrusted
  // as it arrives over HTTP: dispatchChat parses it before anything else, then attaches it when
  // the run is registered, or holds the whole sequence paused when the turn cannot start.
  followUps?: unknown;
  // In-process only (never sent over HTTP — a function does not survive JSON): checked right
  // before the run is registered; false → the turn does not start (409). The session queue
  // uses it so a Stop landing while its next turn is being prepared wins.
  shouldStart?: () => boolean;
}

/** A user message handed to a live run (DispatchParams.inject). The engine decides where it
 *  lands; for the claude CLI that is the next tool boundary of the current turn, or a new turn
 *  at once when the run is idle-resident. */
export interface InjectedInput {
  /** Admission identity, retained through queueing until a native input is assigned. */
  inputId?: string;
  text?: string;
  images?: ImageData[];
}

/** Dispatch result. The run is detached (fire-and-forget); on success the caller gets the
 *  registry runKey immediately and observes progress via the run registry — the HTTP route
 *  streams it through /ws/session-stream; the scheduler polls isRunActive/getRunSnapshot. */
export type DispatchOutcome =
  // `queued`: no turn started; the message waits in the session queue (server/sessionQueue.ts).
  | { ok: true; runKey: string; sessionId: string | null; injected?: boolean; queued?: boolean; startedAt?: number }
  | { ok: false; status: number; error: string };

/** One event fanned out to the run registry. Must carry a discriminating `type`. */
export type RunEvent = { type: string; [key: string]: unknown };

/** The "world" the orchestrator hands a runner. A runner produces side-effects ONLY through
 *  this — it never touches sessionRunHub / globalState / markRunIdle / the close flag. */
export interface RunCtx {
  readonly prompt: string | undefined;       // slash-expanded, validated non-empty (unless images)
  readonly images: ImageData[] | undefined;
  readonly cwd: string;                       // normalized, may be ''
  readonly sessionId: string | undefined;     // resume target (undefined → new session)
  readonly params: DispatchParams;            // pass-through (model / mode / permissionMode / engine)
  readonly signal: AbortSignal;               // wire this to the engine's own cancellation
  /** Feed one event to the run registry (orchestrator: appendRun(currentKey, event)). */
  emit(event: RunEvent): void;
  /** Engine revealed its real sessionId (system.init / thread.started / fs detect). Idempotent.
   *  Updates the run alias AND the sessionId the orchestrator returns. */
  rekey(realSessionId: string): void;
  /** Current registry key (changes after rekey). Diagnostics only. */
  currentKey(): string;
  /** Register (or with null, close) the sink for messages injected into this live run. The
   *  sink returns false once the engine can no longer take input (its input stream closed).
   *  Runners that never call this keep the one-active-run 409 for mid-run sends. */
  acceptInput(sink: ((input: InjectedInput) => boolean) | null): void;
}

/** A runner implements ONLY the engine-specific middle: the run loop + (optional) title. */
export interface EngineRunner {
  /** The run loop. Throw = failure (orchestrator marks 'error' + emits error). Return = success
   *  (orchestrator does the shared teardown). Never call markRunIdle / startRun itself. */
  run(ctx: RunCtx): Promise<void>;
  /** Teardown title source: SDK engines return getSessionTitle(cwd,sid); spawn engines omit. */
  resolveTitle?(cwd: string, sessionId: string): Promise<string | undefined>;
}

/** Static per-engine wiring consumed by the orchestrator + registry. */
export interface EngineSpec {
  name: string;
  /** Sync pre-check BEFORE startRun (e.g. deepseek apiKey). ok:false short-circuits with no
   *  registry side-effects. May mutate params (e.g. resolve model). */
  preflight?(params: DispatchParams): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  runner: EngineRunner;
  /** Answer the title dialog's "suggest a title" prompt (engines/shared/titleSuggestion) on
   *  this engine, with the session's own model, WITHOUT creating or touching a session.
   *  Returns the raw reply; the caller cleans it. */
  suggestTitle?(req: TitleSuggestionRequest): Promise<string>;
}

export interface TitleSuggestionRequest {
  cwd: string;
  sessionId: string;
  prompt: string;
  signal: AbortSignal;
}
