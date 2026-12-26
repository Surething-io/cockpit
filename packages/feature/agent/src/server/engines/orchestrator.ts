import { updateGlobalState, getSessionTitle } from '../state/globalState';
import {
  startRun, appendRun, rekeyRun, markRunIdle, isRunActive, setRunAbort, releaseRun, waitForWriter,
  getRunSnapshot, injectRun, setRunInjector,
} from '../sessionRunHub';
import { snapshotOnRunStart, snapshotOnRunEvent } from '../snapshot/hook';
import { resolveCommandPrompt } from '../lib/slashCommands';
import { loadMentionableSessions, mayMentionSession } from '../lib/sessionBots';
import { Effect } from 'effect';
import { randomUUID } from 'crypto';
import type { DispatchParams, DispatchOutcome, RunCtx, RunEvent, EngineSpec } from './types';
import { formatProviderError } from './shared/providerError';
import { redactDeep } from '@cockpit/shared-utils/redactSecrets';
import { isRecoverySettlement } from '../../shared/recoveryCopy';
import {
  attachFollowUps, enqueue, holdSequence, parseIncomingMessages, setQueueDispatcher, type IncomingMessage,
} from '../sessionQueue';

/**
 * How long a new turn waits for a stopped turn's engine to exit before giving up with 409.
 * Stop is usually followed by a quick resend; the old engine normally exits well within
 * this. Past it the engine is wedged, and starting a second writer on the same session is
 * worse than asking the user to retry.
 */
const WRITER_RELEASE_TIMEOUT_MS = 10_000;
/** A session title lookup slower than this is logged: the run holds its session until it is done. */
const SLOW_TITLE_MS = 3_000;
/** Run events that are the transcript's own content, passed through unscrubbed (see ctx.emit). */
const CONTENT_EVENT_TYPES = new Set(['assistant', 'user', 'stream_event']);

/**
 * The single run-lifecycle skeleton for ALL engines.
 *
 * Both the /api/chat[/engine] HTTP route and the scheduled-task manager call this directly
 * (no HTTP loopback → no port). It owns the guards (#10 one-active-per-session, #5 runId
 * idempotency), the run-registry lifecycle (startRun → setRunAbort → appendRun → markRunIdle),
 * the 'loading'/'unread' global-state transitions, and the detached fire-and-forget run.
 *
 * Engines provide ONLY `spec.runner.run(ctx)` — the engine-specific loop — plus optional
 * `preflight` and `resolveTitle`. Every event flows to the registry exactly as before, so
 * viewers still stream live via /ws/session-stream and the one-writer guard still holds.
 */
export async function dispatchChat(
  spec: EngineSpec,
  body: DispatchParams,
  request?: Request,
): Promise<DispatchOutcome> {
  // Contract A (server/sessionQueue.ts): a sequence is accepted or refused WHOLE here, at the
  // one entry, before any lease is taken — so nothing below can trip over a malformed one.
  let followUps: IncomingMessage[] = [];
  if (body.followUps !== undefined) {
    const parsed = parseIncomingMessages(body.followUps);
    if (typeof parsed === 'string') return { ok: false, status: 400, error: `followUps: ${parsed}` };
    followUps = parsed;
  }
  const runId = (typeof body.runId === 'string' && body.runId) || randomUUID();
  let outcome: DispatchOutcome;
  try {
    outcome = await startTurn(spec, { ...body, runId, followUps: followUps.length ? followUps : undefined }, request);
  } catch (error) {
    holdUnstarted(spec, body, runId, followUps, error instanceof Error ? error.message : String(error));
    throw error;
  }
  if (!outcome.ok) {
    holdUnstarted(spec, body, runId, followUps, outcome.error);
  } else if (outcome.injected && followUps.length) {
    // Joined the live turn: the rest waits behind it like any queued message.
    enqueue({ key: outcome.runKey, cwd: body.cwd || '', messages: followUps, afterLiveRun: true });
  }
  return outcome;
}

/**
 * A sequence whose first turn did not start: keep all of it, the first message included —
 * it never ran — paused on the server, under the key the page knows (contract A).
 */
function holdUnstarted(spec: EngineSpec, body: DispatchParams, runId: string, followUps: IncomingMessage[], error: string): void {
  if (followUps.length === 0) return;
  const head = turnAsMessage(spec, body, runId);
  holdSequence(body.sessionId || runId, body.cwd || '', [head, ...followUps], error, { sessionless: !body.sessionId });
}

/** A turn that did not start, as the queue message that will start it later. */
function turnAsMessage(spec: EngineSpec, body: Omit<DispatchParams, 'followUps'>, runId: string): IncomingMessage {
  return {
    id: runId,
    text: typeof body.prompt === 'string' ? body.prompt : '',
    engine: (typeof body.engine === 'string' && body.engine) || spec.name,
    params: body as unknown as Record<string, unknown>,
    ...(body.images?.length ? { images: body.images } : {}),
  };
}

/** One turn: everything from the busy check to the detached run. `followUps` arrive parsed. */
async function startTurn(
  spec: EngineSpec,
  body: Omit<DispatchParams, 'followUps'> & { runId: string; followUps?: IncomingMessage[] },
  request?: Request,
): Promise<DispatchOutcome> {
  const { sessionId, images, cwd, language, runId } = body;

  // #10: one active run per session — a second concurrent write would corrupt the jsonl.
  // An `inject` send is the exception: it joins the live run instead of starting a second one.
  if (sessionId && isRunActive(sessionId) && !body.inject) {
    return { ok: false, status: 409, error: 'session is already running' };
  }

  // Resolve built-in slash commands (/qa, /fx, …) by language. `cwd` goes in
  // because an `@bot` line whose Bot directory is this session's own cwd runs
  // HERE instead of being delegated — the decision needs the session's
  // directory, which only exists at this level.
  const rawPrompt = body.prompt;
  // `@<session title>` lines need the session Bots' current titles. A read failure must not
  // block the send: the lines are then left as prose, and the reason is in the log.
  const sessionBots = typeof rawPrompt === 'string' && mayMentionSession(rawPrompt)
    ? await Effect.runPromise(loadMentionableSessions.pipe(
      Effect.catchAll((error) => Effect.logWarning('Cannot load session Bots for @ mentions', error).pipe(Effect.as([]))),
    ))
    : [];
  const prompt =
    typeof rawPrompt === 'string' ? resolveCommandPrompt(rawPrompt, language, request, cwd, sessionBots, sessionId) : rawPrompt;

  // Allow images-only (no text).
  const hasContent = (prompt && typeof prompt === 'string') || (images && images.length > 0);
  if (!hasContent) {
    return { ok: false, status: 400, error: 'Missing prompt or images' };
  }

  // Mid-run send: hand the message to the live run. Falls through to a normal start only when
  // that run has already closed its input ('closed' — it is winding down, so the message opens
  // the next run once the writer lease frees, or is queued when that takes too long) or ended
  // in the meantime ('idle').
  let joinsWindingDownRun = false;
  if (sessionId && body.inject) {
    const injected = injectRun(
      sessionId,
      { text: typeof prompt === 'string' ? prompt : undefined, images },
      runId,
    );
    if (injected === 'ok') return { ok: true, runKey: sessionId, sessionId, injected: true };
    if (injected === 'unsupported') {
      return { ok: false, status: 409, error: 'session is already running' };
    }
    joinsWindingDownRun = injected === 'closed';
  }

  // Engine-specific pre-check BEFORE startRun (may resolve model / validate api key).
  if (spec.preflight) {
    const pre = await spec.preflight(body);
    if (!pre.ok) return pre;
  }

  const promptText = typeof prompt === 'string' ? prompt : undefined;

  // #10 ws-converge: the run is fully detached. Start synchronously (client can subscribe by
  // runKey at once), run in the background, return the runKey.
  const abort = new AbortController();
  // registry key: real sessionId for resume; provisional runId for new sessions (rekeyed to the
  // engine's real sessionId on reveal). currentKey/actualSessionId are mutated by rekey().
  let currentKey = sessionId || runId;
  let actualSessionId: string | undefined = sessionId;
  let isClosed = false;
  let hasRecoveryFailure = false;

  // #5 runId idempotency / #10 one-active: startRun is an atomic test-and-set — it returns false
  // if a turn is already live under currentKey. This is the single authoritative guard (the
  // earlier isRunActive at the top is a fast 409 with a clearer message); because it is atomic
  // it also covers a duplicate submit racing across the preflight await above, where two callers
  // could otherwise both pass a separate check-then-act.
  // runId doubles as the turn's identity marker on the seeded _human event (`_turnId`),
  // letting clients dedup the live user bubble without comparing prompt text.
  // `spec.name` is recorded so a delegation started from inside this turn can
  // inherit the engine the user is actually talking to (delegationLive).
  // A turn still streaming under this key is a duplicate: reject at once (startRun below
  // would too, but only after the wait). A STOPPED turn reads idle at once while its
  // engine may still be exiting and writing the transcript — wait for its writer lease
  // before starting a second engine here.
  if (!joinsWindingDownRun && isRunActive(currentKey)) {
    return { ok: false, status: 409, error: 'run already active' };
  }
  if (!(await waitForWriter(currentKey, WRITER_RELEASE_TIMEOUT_MS))) {
    if (joinsWindingDownRun) {
      // The person sent this to a session that is merely slow to finish: it waits in the
      // session queue and starts when the lease frees. The raw prompt goes in, as the queue's
      // dispatch expands commands itself; runId is its id, so a retried request adds nothing.
      enqueue({
        key: currentKey,
        cwd: cwd || '',
        messages: [turnAsMessage(spec, body, runId), ...(body.followUps ?? [])],
        afterLiveRun: true,
      });
      return { ok: true, runKey: currentKey, sessionId: sessionId ?? null, queued: true };
    }
    return { ok: false, status: 409, error: 'previous run is still stopping' };
  }
  // Checked with no await between it and startRun, so a Stop that landed while this turn
  // was being prepared (preflight, writer wait) always wins (sessionQueue, contract A').
  if (typeof body.shouldStart === 'function' && !body.shouldStart()) {
    return { ok: false, status: 409, error: 'stopped before the turn started' };
  }
  if (!startRun(currentKey, cwd || '', promptText, runId, spec.name, images)) {
    return { ok: false, status: 409, error: 'run already active' };
  }
  // A sequence started on an idle session: the rest of it waits behind this run from the
  // very tick the run exists, so it survives the page that sent it (sessionQueue, contract A).
  if (body.followUps?.length) attachFollowUps(currentKey, cwd || '', body.followUps, { sessionless: !sessionId });
  setRunAbort(currentKey, () => {
    abort.abort();
  });
  if (cwd && sessionId) {
    updateGlobalState(cwd, sessionId, 'loading', undefined, promptText, spec.name).catch(() => {});
  }
  // Tool-call snapshots: baseline commit of any pending external changes so the
  // first tool commit of this run diffs against the true pre-run state.
  snapshotOnRunStart(cwd || '', currentKey, spec.name);

  const ctx: RunCtx = {
    prompt: promptText,
    images,
    cwd: cwd || '',
    sessionId,
    params: { ...body, runId },
    signal: abort.signal,
    emit(rawEvent: RunEvent) {
      if (isClosed) return;
      // Errors, results, retries and other status events carry text Cockpit or a provider
      // wrote (formatProviderError surfaces the provider's own error body, which can echo
      // the request's key). Scrub them here, the one point every engine emits through.
      // Model and tool content (assistant/user/stream_event) is the transcript itself and
      // is shown as the engine stored it.
      const event = CONTENT_EVENT_TYPES.has(rawEvent.type) ? rawEvent : redactDeep(rawEvent);
      // Stop blocks model output while the writer still owns recovery settlement.
      if (abort.signal.aborted && !isRecoverySettlement(event)) return;
      if (event.type === 'error' && isRecoverySettlement(event)) hasRecoveryFailure = true;
      appendRun(currentKey, event);
      // Tool-call snapshots: observe every engine's tool_use/tool_result here —
      // the single choke point all providers flow through. Fire-and-forget.
      snapshotOnRunEvent(cwd || '', currentKey, spec.name, event);
    },
    rekey(realSessionId: string) {
      if (!realSessionId) return;
      // Always record the real session id in the registry (rekeyRun handles oldId===newId, the
      // ollama "runId IS the session id" case) so getRunSessionId resolves and scheduled tasks
      // can rebind instead of degrading to a fresh session every round.
      rekeyRun(currentKey, realSessionId);
      currentKey = realSessionId;
      actualSessionId = realSessionId;
      if (cwd) {
        updateGlobalState(cwd, realSessionId, 'loading', undefined, promptText, spec.name).catch(() => {});
      }
    },
    currentKey() {
      return currentKey;
    },
    acceptInput(sink) {
      setRunInjector(currentKey, sink);
    },
  };

  void (async () => {
    try {
      await runAndTeardown();
    } finally {
      // Fence even recovery callbacks before another run can acquire this key.
      isClosed = true;
      // run() has returned (or thrown): the engine writes nothing more. Only now may the
      // next turn on this session start — see waitForWriter above.
      releaseRun(currentKey);
    }
  })();

  async function runAndTeardown(): Promise<void> {
    try {
      await spec.runner.run(ctx);
    } catch (error) {
      if (abort.signal.aborted) {
        // explicit stop: requestStop already emitted the terminal result + marked idle.
        // Undelivered inputs were settled inline; a stop is never a failure.
        isClosed = true;
        markRunIdle(currentKey, 'idle');
        return;
      }
      console.error(`[engine:${spec.name}] run error:`, error);
      // Emit the error event BEFORE the terminal mark — appendRun drops events once the run
      // leaves 'running', so the error must reach subscribers first. formatProviderError keeps
      // the bare message (engines throw Error(msg)) but recovers the HTTP status and the
      // provider's own wording from an APICallError's responseBody, which `.message` alone
      // can drop — that is the difference between "Unauthorized" and "your plan lacks k3".
      ctx.emit({ type: 'error', error: formatProviderError(error) });
      markRunIdle(currentKey, 'error');
      isClosed = true;
      // Best-effort teardown of global state even on failure.
      if (cwd && actualSessionId) {
        const title = await getSessionTitle(cwd, actualSessionId).catch(() => undefined);
        await updateGlobalState(cwd, actualSessionId, 'unread', title, undefined, spec.name).catch(() => {});
      }
      return;
    }
    // Success teardown (shared across all engines).
    if (cwd && actualSessionId) {
      const titleStartedAt = Date.now();
      const title = await (spec.runner.resolveTitle
        ? spec.runner.resolveTitle(cwd, actualSessionId).catch(() => undefined)
        : Promise.resolve(undefined));
      const titleMs = Date.now() - titleStartedAt;
      if (titleMs > SLOW_TITLE_MS) {
        console.error(`[engine:${spec.name}] slow title lookup: session=${actualSessionId} took=${titleMs}ms`);
      }
      await updateGlobalState(cwd, actualSessionId, 'unread', title, undefined, spec.name).catch(() => {});
    }
    isClosed = true;
    // Engines that resolve on abort (Codex) land here too; a stop is never a failure.
    markRunIdle(currentKey, hasRecoveryFailure && !abort.signal.aborted ? 'error' : 'idle');
  }

  return { ok: true, runKey: currentKey, sessionId: actualSessionId ?? null, startedAt: getRunSnapshot(currentKey)?.startedAt };
}

// The session queue dispatches its next message through the same skeleton. It cannot
// import this module (this module imports it), so the dispatch is handed over here.
setQueueDispatcher(dispatchChat);
