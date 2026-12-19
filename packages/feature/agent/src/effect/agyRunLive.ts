import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Cause, Effect, Exit, Option, Queue, type Scope } from 'effect';
import { AgentError, CockpitConfig, FSError } from '@cockpit/effect-core';
import { getSessionFilePath, readJsonFile, mutateJsonFile } from '@cockpit/shared-utils';
import { AcpRpcError, object, type AcpObject, type AcpNotification } from '../server/engines/acp/client';
import { acpTranscriptEvent } from '../server/engines/acp/events';
import { AgyAcpClient } from '../server/engines/agyAcp/client';
import { resolveAgyBinary } from '../server/engines/agyAcp/binary';
import { agyEnv, applyAgyConfig, readAgyBinaryPath, type AgyConfigWant } from '../server/engines/agyAcp/launch';
import { AgyEventAdapter, agyUsage } from '../server/engines/agyAcp/events';
import { AGY_DEFAULT_MODEL } from '../shared/agyModels';
import type { InjectedInput, RunCtx, RunEvent } from '../server/engines/types';
import { appendAgyTranscript } from './agySessionLive';
import { linkAgySubagents } from './agySubagentTranscript';
import { beginAgyIndependent, finishAgyIndependent, settleAgySession } from './agyNativeSessionLive';
import { makeRunInput } from './runInputLive';

const agentError = (cause: unknown, kind: 'protocol' | 'auth' = 'protocol'): AgentError => new AgentError({ provider: 'agy', kind, cause });
const LEVEL = /^[a-z0-9][a-z0-9._-]{0,31}$/i;

export interface AgyRunOptions { binary?: string; args?: string[] }

/** Promise boundary for EngineRunner; preserve the CLI's actionable error message. */
export async function runAgyTurn(ctx: RunCtx, options?: AgyRunOptions): Promise<void> {
  const exit = await Effect.runPromiseExit(runAgy(ctx, options), { signal: ctx.signal });
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause);
    if (error instanceof AgentError && error.cause instanceof Error) throw error.cause;
    throw error;
  }
}

/** Antigravity's own wording for a missing or expired sign-in is not stable; recognise the gist. */
const isSignInError = (cause: unknown): boolean => {
  const message = cause instanceof Error ? cause.message : String(cause);
  return (cause instanceof AcpRpcError && cause.code === -32000) || /sign[ -]?in|log[ -]?in|authenticat|credential|unauthori[sz]ed/i.test(message);
};

/**
 * One cold `agy acp` connection per run. The Cockpit session id IS the Antigravity session
 * id, so a later run resumes it with `session/resume` (no history replay). Antigravity
 * forgets per-session model choices across resumes, so the model and thinking level are
 * applied on every run.
 *
 * Input sent mid-run is admitted into a FIFO and prompted on the same connection once the
 * current prompt completes. Antigravity keeps a prompt open until its background commands
 * finish (verified on agy 1.6.1), so the prompt response alone ends a turn.
 */
export function runAgy(ctx: RunCtx, options: AgyRunOptions = {}): Effect.Effect<void, AgentError | FSError> {
  return Effect.scoped(Effect.gen(function* () {
    const transcript: { id?: string } = {};
    const inputs = yield* makeRunInput(ctx, (pending) => Effect.gen(function* () {
      const reason = ctx.signal.aborted ? 'the run was cancelled' : 'the run failed';
      yield* Effect.sync(() => ctx.emit({ type: 'error', error: `Input did not complete because ${reason}.`, undeliveredInputs: pending }));
      if (!transcript.id) return;
      const text = `Input did not complete because ${reason}:\n${pending.map((input) => input.text || '[image input]').join('\n')}`;
      yield* appendAgyTranscript(ctx.cwd, transcript.id, { type: 'user', isMeta: true, message: { role: 'user', content: text } }).pipe(
        Effect.catchAll((error) => Effect.logWarning('Cannot persist undelivered Antigravity input', error)),
      );
    }));
    // An independent turn runs in a fresh native conversation and is appended to this one
    // afterwards (agyNativeSessionLive), so the model never sees the prior turns.
    const independent = Boolean(ctx.sessionId && ctx.params.noHistory);
    const branch: { id?: string } = {};
    if (ctx.sessionId) {
      // An interrupted edit or independent turn is finished first; resuming past one would
      // run on a native history the display transcript does not show, so it is not attempted.
      yield* settleAgySession(ctx.cwd, ctx.sessionId).pipe(Effect.mapError((error) => agentError(new Error(
        `Cannot continue this Antigravity session: an earlier edit or independent turn could not be completed (${
          error.cause instanceof Error ? error.cause.message : String(error.cause)}). Retry, or start a new session.`))));
    }
    if (independent) {
      // Registered before the client so it runs after the CLI has exited and released the store.
      yield* Effect.addFinalizer(() => branch.id ? finishAgyIndependent(ctx.cwd, ctx.sessionId!).pipe(
        Effect.catchAll((error) => Effect.logError('Cannot merge independent Antigravity turn; recovery retries before the next resume', error)),
      ) : Effect.void);
    }

    const cfg = yield* CockpitConfig;
    const binaryPath = yield* readAgyBinaryPath(join(cfg.cockpitDir, 'settings.json'));
    const binary = options.binary ?? (yield* Effect.try({
      try: () => resolveAgyBinary(binaryPath),
      catch: (cause) => agentError(cause),
    }));

    const queue = yield* Queue.unbounded<AcpNotification>();
    yield* Effect.addFinalizer(() => Queue.shutdown(queue));
    const offer = (method: string, params: AcpObject): void => { queue.unsafeOffer({ method, params }); };
    const env = agyEnv({ COCKPIT_RUN_ID: ctx.currentKey(), COCKPIT_CWD: ctx.cwd || undefined });
    const session = { id: ctx.sessionId };
    const client = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new AgyAcpClient({
          purpose: 'run', binary, ...(options.args ? { args: options.args } : {}),
          cwd: ctx.cwd || process.cwd(), env,
          onNotification: ({ method, params }) => offer(method, params),
          onClosed: (error) => offer('$closed', { error }),
          onRequest: (method) => {
            if (method === 'session/request_permission') {
              // Unreachable for a 'run' launch (it skips prompts, launch.ts); refuse rather than hang if it changes.
              offer('$notice', { text: 'Antigravity asked for a permission Cockpit cannot grant here. The action was declined.' });
              return { outcome: { outcome: 'cancelled' } };
            }
            throw new Error(`Unsupported Antigravity ACP client request: ${method}`);
          },
        }),
        catch: (cause) => agentError(cause),
      }),
      (connection) => Effect.gen(function* () {
        if (ctx.signal.aborted && session.id) {
          yield* Effect.try({ try: () => connection.notify('session/cancel', { sessionId: session.id }), catch: agentError }).pipe(Effect.ignore);
          yield* Effect.sleep('200 millis');
        }
        yield* Effect.sync(() => connection.dispose());
        const exited = yield* Effect.promise(() => connection.exited).pipe(Effect.timeoutOption('3 seconds'));
        if (Option.isNone(exited)) {
          yield* Effect.sync(() => connection.dispose(true));
          yield* Effect.promise(() => connection.exited).pipe(Effect.timeout('1 second'), Effect.ignore);
        }
      }),
    );
    const request = (method: string, params: AcpObject): Effect.Effect<AcpObject, AgentError> =>
      Effect.tryPromise({ try: () => client.request(method, params), catch: (cause) => agentError(cause) }).pipe(
        Effect.timeoutFail({ duration: '60 seconds', onTimeout: () => agentError(new Error(`Antigravity ACP ${method} timed out`)) }),
      );

    yield* request('initialize', {
      protocolVersion: 1, clientInfo: { name: 'cockpit', version: '1' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const setupParams = { cwd: ctx.cwd || process.cwd(), mcpServers: [] };
    const opened = yield* (ctx.sessionId && !independent
      ? request('session/resume', { ...setupParams, sessionId: ctx.sessionId })
      : request('session/new', setupParams)
    ).pipe(Effect.mapError((error) => isSignInError(error.cause)
      ? agentError(new Error(`Antigravity is not signed in. Run agy in a terminal and sign in with Google, then retry. (${String(error.cause instanceof Error ? error.cause.message : error.cause)})`), 'auth')
      : error));
    const nativeSessionId = typeof opened.sessionId === 'string' ? opened.sessionId : independent ? undefined : ctx.sessionId;
    if (!nativeSessionId || !/^[a-zA-Z0-9_-]+$/.test(nativeSessionId)) return yield* Effect.fail(agentError(new Error('Antigravity ACP returned no session id')));
    // The Cockpit (display) session; differs from the native one only for an independent turn.
    const sessionId = independent ? ctx.sessionId! : nativeSessionId;
    if (independent) {
      branch.id = nativeSessionId;
      yield* beginAgyIndependent(ctx.cwd, sessionId, nativeSessionId);
    }
    session.id = nativeSessionId;
    transcript.id = sessionId;
    ctx.rekey(sessionId);
    ctx.emit({ type: 'system', subtype: 'init', session_id: sessionId });
    // Discard setup chatter (available commands, initial usage) queued before the first prompt.
    yield* Queue.takeAll(queue);

    // Model + thinking level: this run's choice, else the session's last one, else the account default.
    const preferencesPath = getSessionFilePath(ctx.cwd || process.cwd());
    type Preferences = { agyModels?: Record<string, string>; agyReasoningEfforts?: Record<string, string> };
    const preferences = yield* Effect.tryPromise({
      try: () => readJsonFile<Preferences>(preferencesPath, {}),
      catch: (cause) => new FSError({ path: preferencesPath, op: 'read', cause }),
    });
    const requested = typeof ctx.params.model === 'string' ? ctx.params.model.trim() : preferences.agyModels?.[sessionId] ?? '';
    const reasoning = ctx.params.agyReasoningEffort ?? preferences.agyReasoningEfforts?.[sessionId] ?? '';
    if ((requested && !LEVEL.test(requested) && requested !== AGY_DEFAULT_MODEL) || (reasoning && !LEVEL.test(reasoning))) {
      return yield* Effect.fail(agentError(new Error('Invalid Antigravity model or thinking level')));
    }
    // Every value here was picked by the user (now or on an earlier turn of this session), so
    // one the account does not offer fails the turn instead of running on something else.
    // Plan mode: Antigravity writes an implementation plan artifact and edits nothing. A
    // resume starts in the default mode, so a turn without it needs no reset.
    const wants: AgyConfigWant[] = [
      ...(requested && requested !== AGY_DEFAULT_MODEL ? [{ category: 'model' as const, value: requested, required: true,
        unsupported: `Antigravity does not offer model "${requested}" on this account. Pick another model.` }] : []),
      ...(reasoning ? [{ category: 'thought_level' as const, value: reasoning, required: true,
        unsupported: `Antigravity does not offer thinking level "${reasoning}" for this model. Pick another level.` }] : []),
      ...(ctx.params.permissionMode === 'plan' ? [{ category: 'mode' as const, value: 'plan', required: true,
        unsupported: 'This Antigravity version has no plan mode. Turn off plan mode to continue.' }] : []),
    ];
    const effective = yield* applyAgyConfig(opened, wants, request, nativeSessionId, (message) => agentError(new Error(message)));
    const activeModel = effective.model ?? (requested && requested !== AGY_DEFAULT_MODEL ? requested : AGY_DEFAULT_MODEL);
    yield* Effect.tryPromise({
      try: () => mutateJsonFile<Preferences>(preferencesPath, {}, (current) => ({
        ...current, agyModels: { ...current.agyModels, [sessionId]: activeModel },
        agyReasoningEfforts: { ...current.agyReasoningEfforts, [sessionId]: reasoning },
      })), catch: (cause) => new FSError({ path: preferencesPath, op: 'write', cause }),
    });
    yield* Queue.takeAll(queue);

    yield* appendAgyTranscript(ctx.cwd, sessionId, { type: 'system', subtype: 'init', engine: 'agy', model: activeModel });
    let pendingBlocks: AcpObject[] = [];
    const flush = (usage?: AcpObject): Effect.Effect<void, FSError> => Effect.suspend(() => {
      if (!pendingBlocks.length && !usage) return Effect.void;
      const content = pendingBlocks;
      pendingBlocks = [];
      return appendAgyTranscript(ctx.cwd, sessionId, { type: 'assistant', message: {
        role: 'assistant', content, model: activeModel, ...(usage ? { usage } : {}),
      } }).pipe(Effect.asVoid);
    });
    yield* Effect.addFinalizer(() => flush().pipe(Effect.catchAll((error) => Effect.logWarning('Cannot save partial Antigravity output', error))));
    const fail = (cause: unknown): Effect.Effect<never, AgentError | FSError> => flush().pipe(Effect.andThen(appendAgyTranscript(ctx.cwd, sessionId, {
      type: 'user', isMeta: true, message: { role: 'user', content: `Antigravity error: ${cause instanceof Error ? cause.message : String(cause)}` },
    })), Effect.flatMap(() => Effect.fail(agentError(cause))));
    /** This turn's subagent calls, linked to their child conversations when it ends. */
    const turnTasks: string[] = [];
    const emit = (event: RunEvent): Effect.Effect<void, FSError> => Effect.gen(function* () {
      ctx.emit(event);
      const record = acpTranscriptEvent(event);
      if (!record) return;
      if (event.type === 'stream_event') {
        for (const block of object(record.message).content as AcpObject[]) {
          const previous = pendingBlocks.at(-1);
          const key = block.type === 'thinking' ? 'thinking' : 'text';
          if (previous && previous.type === block.type) previous[key] = String(previous[key] ?? '') + String(block[key] ?? '');
          else pendingBlocks.push(block);
        }
      } else {
        yield* flush();
        yield* appendAgyTranscript(ctx.cwd, sessionId, record);
        for (const block of Array.isArray(object(record.message).content) ? object(record.message).content as AcpObject[] : []) {
          if (block.type === 'tool_use' && block.name === 'Task' && typeof block.id === 'string') turnTasks.push(block.id);
        }
      }
    });

    /** One `session/prompt`, returning once Antigravity answers it. */
    const promptOnce = (input: InjectedInput): Effect.Effect<void, AgentError | FSError, Scope.Scope> => Effect.gen(function* () {
      if (input.inputId) ctx.emit({ type: 'system', subtype: 'input_started', inputId: input.inputId });
      const inputSourceId = yield* appendAgyTranscript(ctx.cwd, sessionId, { type: 'user', message: { role: 'user', content: [
        ...(input.text ? [{ type: 'text', text: input.text }] : []),
        ...(input.images ?? []).map((image) => ({ type: 'image', source: image })),
      ] } });
      if (input.inputId) {
        ctx.emit({ type: 'system', subtype: 'input_binding', inputId: input.inputId, sourceId: inputSourceId });
        yield* inputs.delivered(input.inputId);
      }
      const promptId = randomUUID();
      const prompt = [
        ...(input.text ? [{ type: 'text', text: input.text }] : []),
        ...(input.images ?? []).map((image) => ({ type: 'image', mimeType: image.media_type, data: image.data })),
      ];
      yield* Effect.forkScoped(Effect.tryPromise({
        try: () => client.request('session/prompt', { sessionId: nativeSessionId, prompt }),
        catch: (cause) => agentError(cause),
      }).pipe(Effect.match({
        onFailure: (error) => offer('$closed', { error: error.cause }),
        // Tagged with its prompt so a late reply can never complete the next prompt.
        onSuccess: (response) => offer('$complete', { ...response, $promptId: promptId }),
      })));
      const adapter = new AgyEventAdapter();
      const context: { used?: number; size?: number } = {};
      while (true) {
        const { method, params } = yield* Queue.take(queue);
        if (typeof params.sessionId === 'string' && params.sessionId !== nativeSessionId) continue;
        if (method === '$closed') {
          for (const event of adapter.closeOpenTools('The Antigravity CLI stopped before this tool finished.')) yield* emit(event);
          return yield* fail(params.error);
        }
        if (method === '$notice') {
          yield* emit({ type: 'assistant', message: { content: [{ type: 'text', text: String(params.text) }] } });
          continue;
        }
        if (method === '$complete') {
          if (params.$promptId !== promptId) continue;
          for (const event of adapter.closeOpenTools(params.stopReason === 'cancelled' ? 'Cancelled.' : 'Antigravity ended the turn before this tool finished.')) yield* emit(event);
          const usage = agyUsage(params.usage);
          if (usage) ctx.emit({ type: 'usage_update', ...usage });
          yield* flush(usage);
          // Drill-in only; a turn is never failed for it (old-style matching remains).
          yield* linkAgySubagents(ctx.cwd, sessionId, nativeSessionId, turnTasks.splice(0)).pipe(
            Effect.catchAll((error) => Effect.logWarning('Cannot record Antigravity subagent links', error)));
          // An independent turn's occupancy is its own small branch, not this session's context.
          if (context.used !== undefined && !independent) {
            yield* appendAgyTranscript(ctx.cwd, sessionId, { type: 'system', subtype: 'context_usage', model: activeModel,
              usedTokens: context.used, ...(context.size !== undefined ? { contextWindow: context.size } : {}) });
          }
          if (params.stopReason === 'refusal') return yield* fail(new Error('Antigravity refused to continue this request.'));
          return;
        }
        if (method !== 'session/update') continue;
        const update = object(params.update);
        if (update.sessionUpdate === 'usage_update') {
          if (typeof update.used === 'number') context.used = update.used;
          if (typeof update.size === 'number') context.size = update.size;
          continue;
        }
        for (const event of adapter.update(update)) yield* emit(event);
      }
    });

    let next = yield* inputs.next;
    while (Option.isSome(next)) {
      if (ctx.signal.aborted) return;
      yield* promptOnce(next.value);
      yield* flush();
      yield* inputs.complete;
      next = yield* inputs.next;
    }
    if (ctx.signal.aborted) return;
    ctx.emit({ type: 'result', subtype: 'success', session_id: sessionId });
  })).pipe(Effect.withSpan('agent.agy.run'));
}
