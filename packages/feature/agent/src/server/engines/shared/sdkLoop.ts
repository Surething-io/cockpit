import { query } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'crypto';
import type { RunCtx, ImageData, InjectedInput } from '../types';
import { captureClaudeContextUsage } from '../../context/claudeContextStore';

type SdkOptions = Record<string, unknown>;

/**
 * Upper bound on waiting for a Claude Code child to exit after its input closed. The SDK
 * closes stdin, gives the CLI ~2 s to shut down, then force-kills it; this only has to
 * outlast that.
 */
const CHILD_EXIT_TIMEOUT_MS = 5_000;

/**
 * A run that takes longer than this between closing its input and the child's exit is logged with
 * the time each step took: nothing else can start on the session meanwhile.
 */
const SLOW_WIND_DOWN_MS = 3_000;

/** The slice of the SDK's ProcessTransport this file relies on. Not public API. */
interface SdkTransportInternals {
  process?: { exitCode: number | null; signalCode?: string | null };
  waitForExit?: () => Promise<void>;
}

/**
 * Wait (bounded) until this attempt's Claude Code child has exited. Closing the query does
 * NOT wait for it — Query.cleanup() calls transport.close() without awaiting the process —
 * and the CLI writes the session transcript itself, so returning earlier lets the next turn
 * (or a compaction retry) start a second writer on the same session.
 *
 * Reaches into the SDK's ProcessTransport (`transport.process`, `transport.waitForExit`).
 * Every access is optional, so a missing member degrades to "don't wait";
 * sdkTransportInternals.test.ts pins both against the installed SDK, so an upgrade that
 * moves them fails a test instead of silently dropping the wait.
 */
export async function waitForSdkChildExit(response: unknown, timeoutMs = CHILD_EXIT_TIMEOUT_MS): Promise<void> {
  const transport = (response as { transport?: SdkTransportInternals } | null)?.transport;
  const proc = transport?.process;
  if (!transport?.waitForExit || !proc) return;
  // waitForExit only resolves on a future 'exit' event: an already-exited child (non-zero
  // code, not killed) would never resolve it.
  if (proc.exitCode !== null || proc.signalCode) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    transport.waitForExit().catch(() => {}), // abort / non-zero exit reject — gone either way
    new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  clearTimeout(timer);
}

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: ImageData['media_type']; data: string } };

/** Build the SDK options for one attempt. `abort` is the controller for THIS attempt (the loop
 *  creates a fresh one per compaction retry and forwards ctx.signal into it). Engine-specific
 *  knobs (env, permissionMode, CLAUDE_CONFIG_DIR, plan canUseTool) live in here. `resume` is the
 *  session id to resume (undefined on first attempt for a new session).
 *
 *  `isRetry` marks a compaction retry, which the loop always drives with `resume` (added after
 *  this returns). Builders that would otherwise emit `sessionId` must skip it then: the SDK
 *  rejects `sessionId` together with `resume` unless `forkSession` is also set. */
export type BuildSdkOptions = (
  abort: AbortController,
  resume: string | undefined,
  isRetry: boolean,
) => SdkOptions;

const MAX_COMPACTION_RETRIES = 1;

/**
 * Results tolerated while a sent message still has no turn of its own before giving up on its
 * stamp. Normally one is enough: a turn the CLI queued ahead of ours (a resume's orphan-task
 * notification) runs first. The bound only stops a CLI that never stamps from holding the
 * input open forever.
 */
const MAX_RESULTS_BEFORE_START = 3;

/** Forward the CLI's stderr into the server log.
 *
 *  The SDK pipes the child's stderr ONLY when `options.stderr` is set — otherwise it spawns with
 *  stdio[2]='ignore' and throws that output away, so every CLI-side failure (unknown flag after a
 *  version bump, libc mismatch, outright crash) reaches us as a bare
 *  "Claude Code process exited with code 1" with the actual reason already discarded.
 *
 *  Forwarding verbatim is safe: a healthy run writes nothing to stderr. The per-attempt byte
 *  budget is a flood guard, not an exact cap — it stops on the first chunk past the limit.
 *
 *  Permitted `console.error` under EFFECT.md §0 (subprocess IPC adapter gateway). */
const STDERR_LOG_BUDGET_BYTES = 10_000;

function makeStderrForwarder() {
  let spent = 0;
  return (data: string) => {
    if (spent > STDERR_LOG_BUDGET_BYTES) return;
    spent += data.length;
    const text = data.trimEnd();
    if (text) console.error(`[claude:stderr] ${text}`);
    if (spent > STDERR_LOG_BUDGET_BYTES) console.error('[claude:stderr] … further output suppressed');
  };
}

/** Forward ctx.signal into a fresh AbortController (query() takes an AbortController, not a
 *  signal; each compaction retry needs its own). */
function follow(ctx: RunCtx): AbortController {
  const ac = new AbortController();
  if (ctx.signal.aborted) ac.abort();
  else ctx.signal.addEventListener('abort', () => ac.abort(), { once: true });
  return ac;
}

/**
 * Shared SDK run loop for Anthropic-SDK engines (claude / deepseek).
 *
 * Identical across these engines: build content (text ∪ images) → query() → stream events to
 * the registry → on system.init rekey to the real sessionId → on context compaction (stream
 * ends without a result) re-query with 'continue'. The only engine variance is `buildOptions`
 * (env, permissionMode, config dir), injected by the caller.
 */
export async function runSdkLoop(ctx: RunCtx, buildOptions: BuildSdkOptions): Promise<void> {
  const unfinished = new Map<string, InjectedInput>();
  if (ctx.params.runId) unfinished.set(ctx.params.runId, { inputId: ctx.params.runId, text: ctx.prompt, images: ctx.images });
  // Inputs the CLI has stamped (user_message_uuid[s]) on its output. Only a stamped
  // input is a persisted user row: one handed over but not yet dequeued survives a
  // Stop only as a `queue-operation` line, which history does not render. So Stop
  // reports every unstamped input, whether still queued here or already pulled.
  const delivered = new Set<string>();
  const firstContent = userContent(ctx.prompt, ctx.images);

  // Background-task persistence: run every turn over a STREAMING input so the underlying claude
  // process stays alive while `run_in_background` shells (and other backgrounded tasks) are still
  // in flight. Membership is driven by `system/background_tasks_changed` (a level signal, replace
  // semantics) with the `system/task_started` / `system/task_notification` edges as the fallback
  // for CLIs that predate it (verified: foreground subagents also notify,
  // BEFORE their turn's `result`, so they never leave anything pending). We hold the input stream
  // open — the process resident — until every started task has reported back, then close it so the
  // process winds down. With no pending task, the stream closes on the first `result` —
  // behaviourally identical to the old one-shot call. While resident, the SDK proactively delivers
  // a background task's notification and auto-runs a follow-up turn on this same stream (no nudge).
  const pendingTasks = new Set<string>();

  // Messages we sent that no turn has started on yet, by uuid. A `result` is not necessarily the
  // answer to our message: on resume the CLI first runs whatever it queued itself (e.g. a
  // notification about background tasks the previous process left behind), so closing on that
  // result would end the input before our prompt ever ran — the CLI then answers it anyway,
  // after EOF, and stays up on any background task it starts, while every later send is turned
  // away. The CLI stamps each reply with the uuid(s) of the user message(s) it answers
  // (`user_message_uuid(s)`), which is what clears an entry here. Only messages that will start
  // a turn of their own are tracked: one folded into a running turn is not reliably stamped.
  const awaitingStart = new Set<string>();
  let resultsSinceStart = 0;
  let turnActive = false;
  let respondingInputId: string | undefined;

  // closeInput() lets the current attempt's input generator return, ending the streaming turn.
  // Held in an outer binding so an abort (user stop) can close whichever gate is live.
  let closeInput: () => void = () => {};
  let gateClosed = false;
  if (!ctx.signal.aborted) {
    ctx.signal.addEventListener('abort', () => closeInput(), { once: true });
  }

  // Messages the user sends while this run is live (orchestrator inject). Queued here and
  // drained by the live attempt's input generator; `wakeInput` nudges it when one arrives.
  // `priority: 'next'` lets the CLI fold the message in at the current turn's next tool
  // boundary, or start a turn at once when the run sits idle on background tasks. Once the
  // input is closed the sink refuses, and the orchestrator opens a fresh run instead — a
  // message yielded just before the close is still answered, as the CLI drains its queue
  // before exiting.
  const injected: Array<{ content: string | ContentBlock[]; inputId?: string }> = [];
  let wakeInput: () => void = () => {};
  ctx.acceptInput((input) => {
    if (gateClosed || ctx.signal.aborted) return false;
    if (input.inputId) unfinished.set(input.inputId, input);
    injected.push({ content: userContent(input.text, input.images), inputId: input.inputId });
    wakeInput();
    return true;
  });

  let failed = false;
  try {
    for (let attempt = 0; attempt <= MAX_COMPACTION_RETRIES; attempt++) {
      gateClosed = false;
      // Wind-down timing, for the slow-exit log below.
      let answeredAt = 0;
      let inputClosedAt = 0;
      let streamEndedAt = 0;
      let suggestionAt = 0;
      const gateOpen = new Promise<void>((resolve) => {
        closeInput = () => {
          if (!gateClosed) {
            gateClosed = true;
            inputClosedAt = Date.now();
            resolve();
          }
        };
      });
      if (ctx.signal.aborted) closeInput();

      const isRetry = attempt > 0;
      const firstUuid = randomUUID();
      const inputIds = new Map<string, string>();
      const firstInputId = isRetry ? respondingInputId ?? ctx.params.runId : ctx.params.runId;
      if (firstInputId) inputIds.set(firstUuid, firstInputId);
      awaitingStart.clear(); // a retry's 'continue' supersedes whatever the failed attempt sent
      resultsSinceStart = 0;
      awaitingStart.add(firstUuid);
      const firstYield = {
        type: 'user' as const,
        uuid: firstUuid,
        // A compaction retry resumes the same session with 'continue'; the first attempt sends the
        // user turn (text ∪ images).
        message: { role: 'user' as const, content: isRetry ? 'continue' : firstContent },
        parent_tool_use_id: null,
        session_id: ctx.sessionId || `session-${ctx.currentKey()}`,
      };
      const input = (async function* () {
        // Once Stop has fired, hand nothing more to the SDK: it would drop the message
        // unwritten anyway. Delivery itself is confirmed only by the CLI's stamp.
        if (ctx.signal.aborted) return;
        if (!isRetry && ctx.params.runId) {
          ctx.emit({ type: 'system', subtype: 'input_binding', inputId: ctx.params.runId, sourceId: firstUuid });
        }
        yield firstYield;
        // Keep the process resident until the turn (and any background tasks) drain, passing on
        // whatever the user sends meanwhile.
        for (;;) {
          for (let next = ctx.signal.aborted ? undefined : injected.shift(); next;
            next = ctx.signal.aborted ? undefined : injected.shift()) {
            const uuid = randomUUID();
            if (next.inputId) {
              inputIds.set(uuid, next.inputId);
              ctx.emit({ type: 'system', subtype: 'input_binding', inputId: next.inputId, sourceId: uuid });
            }
            // Sent while the run idles on background tasks → it starts a turn of its own.
            if (!turnActive) awaitingStart.add(uuid);
            yield {
              type: 'user' as const,
              uuid,
              message: { role: 'user' as const, content: next.content },
              parent_tool_use_id: null,
              session_id: ctx.currentKey(),
              priority: 'next' as const,
            };
          }
          if (gateClosed || ctx.signal.aborted) return;
          await new Promise<void>((resolve) => {
            wakeInput = resolve;
            void gateOpen.then(resolve);
          });
        }
      })();

      const attemptAbort = follow(ctx);
      const resume = isRetry ? ctx.currentKey() : ctx.sessionId;
      const built = isRetry
        ? { ...buildOptions(attemptAbort, resume, true), resume }
        : buildOptions(attemptAbort, ctx.sessionId, false);
      const options = { ...built, stderr: makeStderrForwarder() };

      const response = query({ prompt: input, options });

      const consumed = new Set<string>();
      try {
        let receivedResult = false;
        let resultError: Error | undefined;
        for await (const message of response) {
          const stamped = message as { parent_tool_use_id?: string | null; user_message_uuid?: string; user_message_uuids?: string[] };
          const stamps = stamped.user_message_uuids ?? (stamped.user_message_uuid ? [stamped.user_message_uuid] : []);
          // The SDK buffers CLI output independently of this loop, so a message read
          // after Stop may still prove an input was persisted. Record that first.
          if (stamped.parent_tool_use_id == null) {
            for (const uuid of stamps) {
              const admitted = inputIds.get(uuid);
              if (admitted) delivered.add(admitted);
            }
          }
          if (ctx.signal.aborted) {
            closeInput();
            break;
          }

          const msg = message as {
            type?: string;
            subtype?: string;
            session_id?: string;
            task_id?: string;
            ambient?: boolean;
            tasks?: Array<{ task_id: string; ambient?: boolean }>;
            is_error?: boolean;
            errors?: string[];
            result?: string;
            parent_tool_use_id?: string | null;
            user_message_uuid?: string;
            user_message_uuids?: string[];
          };
          if (msg.type === 'system' && msg.subtype === 'init') turnActive = true;
          if (msg.parent_tool_use_id == null) {
            for (const uuid of msg.user_message_uuids ?? (msg.user_message_uuid ? [msg.user_message_uuid] : [])) {
              const admitted = inputIds.get(uuid);
              if (admitted) consumed.add(admitted);
            }
            if (msg.type === 'result') {
              if (!msg.is_error) for (const id of consumed) unfinished.delete(id);
              consumed.clear();
            }
          }
          for (const uuid of msg.user_message_uuids ?? (msg.user_message_uuid ? [msg.user_message_uuid] : [])) {
            if (awaitingStart.delete(uuid)) resultsSinceStart = 0;
          }
          // The primary stamp owns this reply; the plural list also includes inputs
          // folded into a typed turn and must not move that turn's earlier output.
          const inputId = msg.parent_tool_use_id == null && msg.user_message_uuid
            ? inputIds.get(msg.user_message_uuid) : undefined;
          if (inputId) {
            respondingInputId = inputId;
            ctx.emit({ type: 'system', subtype: 'input_started', inputId });
          }
          // New session: the engine reveals its real sessionId in the system.init event.
          if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id) {
            ctx.rekey(msg.session_id);
          }
          // Track background-task lifecycle to decide when the process may wind down.
          //
          // `background_tasks_changed` is a LEVEL signal with REPLACE semantics — the SDK documents it
          // as the correct input for "is background work running", precisely because pairing the
          // task_started/task_notification edges lets one missed bookend wedge the set non-empty and
          // hold this process resident forever. Swap the whole set on every payload. CLIs predating
          // this event emit nothing here, so the edge bookends below remain as the fallback and those
          // versions keep today's behaviour verbatim.
          if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
            pendingTasks.clear();
            for (const t of msg.tasks ?? []) if (!t.ambient) pendingTasks.add(t.task_id);
          }
          // `ambient` marks housekeeping the CLI does not surface as user work (skip_transcript tasks,
          // auto-started live-update watchers). They can outlive the turn indefinitely, so counting one
          // would keep every session resident forever — the SDK tells hosts to exclude them.
          if (msg.type === 'system' && msg.subtype === 'task_started' && msg.task_id && !msg.ambient) {
            pendingTasks.add(msg.task_id);
          }
          if (msg.type === 'system' && msg.subtype === 'task_notification' && msg.task_id) {
            pendingTasks.delete(msg.task_id);
          }
          if (msg.type === 'prompt_suggestion') suggestionAt = Date.now();
          if (msg.type === 'result') {
            receivedResult = true;
            answeredAt = Date.now();
            if (msg.is_error) {
              resultError = new Error(msg.errors?.join('\n') || msg.result || msg.subtype || 'Claude turn failed');
              // An error result is terminal even without a user stamp or task notification.
              closeInput();
            }
            turnActive = false;
            if (awaitingStart.size > 0 && ++resultsSinceStart >= MAX_RESULTS_BEFORE_START) awaitingStart.clear();
          }

          ctx.emit(message as { type: string; [k: string]: unknown });

          // The CLI only answers get_context_usage while it is alive, i.e. now —
          // before closeInput below lets it exit. Bounded and failure-tolerant.
          if (msg.type === 'result' && !msg.is_error && !ctx.signal.aborted && msg.parent_tool_use_id == null) {
            await captureClaudeContextUsage(response, ctx.cwd, ctx.currentKey());
          }

          // Turn produced a result, nothing is still running in the background, and every message we
          // sent has had its turn → close the input so the process winds down. If a task is still
          // pending, stay resident and let the SDK deliver its notification + auto-run the follow-up
          // turn on this stream.
          if (msg.type === 'result' && pendingTasks.size === 0 && awaitingStart.size === 0) closeInput();
        }
        streamEndedAt = Date.now();
        closeInput(); // ensure the generator can return even if the stream ended on its own

        if (resultError && !ctx.signal.aborted) {
          ctx.acceptInput(null);
          throw resultError;
        }
        if (receivedResult || ctx.signal.aborted) break;
        if (attempt === MAX_COMPACTION_RETRIES) throw new Error('Claude stream ended without a result after compaction retries.');

        // Stream ended without a result → likely context compaction; loop re-queries with 'continue'.
      } finally {
        closeInput();
        // The CLI owns persistence until its child exits, including error paths.
        await waitForSdkChildExit(response);
        const exitedAt = Date.now();
        // Counted from the close, not the answer: a run may stay open on background tasks.
        if (answeredAt && streamEndedAt && !ctx.signal.aborted && exitedAt - inputClosedAt > SLOW_WIND_DOWN_MS) {
          console.error(
            `[claude] slow wind-down: session=${ctx.currentKey()}`
            + ` answer→input closed=${inputClosedAt - answeredAt}ms`
            + (suggestionAt ? ` input closed→suggestion=${suggestionAt - inputClosedAt}ms` : ' suggestion=none')
            + ` input closed→stream end=${streamEndedAt - inputClosedAt}ms`
            + ` stream end→child exit=${exitedAt - streamEndedAt}ms`,
          );
        }
      }
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    closeInput();
    ctx.acceptInput(null);
    // Stop takes precedence over a failure it may have caused (e.g. an AbortError):
    // a cancelled run reports only inputs that never reached the CLI, while a
    // failed run cannot confirm completion of anything it accepted.
    const cancelled = ctx.signal.aborted;
    const pending = [...unfinished.values()]
      .filter((input) => !cancelled || !input.inputId || !delivered.has(input.inputId));
    if (pending.length && (cancelled || failed)) {
      ctx.emit({ type: 'error',
        error: cancelled
          ? 'Input was not delivered because the run was cancelled.'
          : 'Input completion could not be confirmed because the run failed.',
        undeliveredInputs: pending,
      });
    }
  }
}

/** A user message's content: images first (so the model sees them before text), then text.
 *  Plain string when there are no images. */
function userContent(text: string | undefined, images: ImageData[] | undefined): string | ContentBlock[] {
  if (!images || images.length === 0) return text ?? '';
  const content: ContentBlock[] = images.map((img) => ({
    type: 'image',
    source: { type: 'base64', media_type: img.media_type, data: img.data },
  }));
  if (text) content.push({ type: 'text', text });
  return content;
}
