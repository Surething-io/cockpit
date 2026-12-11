// Scoped Pi SDK integration; Pi owns tools, persistence, compaction and retries.
import { Effect, Option } from 'effect';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import type { AgentSession, SessionManager, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { AgentError } from '@cockpit/effect-core';
import type { ImageContent } from '@earendil-works/pi-ai';
import { getPiSessionsDir, PI_AGENT_DIR, sanitizedSpawnEnv, type PiEngine } from '@cockpit/shared-utils';
import type { RunCtx } from '../server/engines/types';
import { piRunEvents, createPiRunUsage } from '../server/engines/piEvents';
import { makeRunInput } from './runInputLive';
import { findPiSession } from './piSessionLive';
import { openPiSessionForWrite } from './piSessionWriteLive';
import type { PiModelOverride } from '../server/engines/shared/piModelCapabilities';
import { resolvePiModel } from './piModelLive';
import { makePiSubagentExtension } from './piSubagentLive';
import { compactionReserveTokens, summarizeInContext } from './piInContextCompaction';
import { makeFailureLoopGuard } from './piFailureLoopGuard';
import { makeTodoExtension, TODO_TOOL } from './piTodo';
import { currentEnvironment, systemPrompt } from './piWorkingRules';
import { ENVIRONMENT_BASELINE_ENTRY, ENVIRONMENT_UPDATE_MESSAGE, planEnvironment } from './piEnvironmentSnapshot';
import { piThinkingOptions, resolvePiThinking } from './piThinkingLive';
import { OLLAMA_RUN_CONTEXT_ENTRY, type OllamaRunContext } from '../shared/piThinking';

export interface PiAgentConfig {
  engine: PiEngine;
  baseUrl: string;
  apiKey: string;
  contextWindow?: number;
  outputBudget?: number;
  modelDefinitions?: Record<string, PiModelOverride>;
}

const piImages = (images: RunCtx['images']): ImageContent[] | undefined =>
  images?.map((image) => ({ type: 'image', data: image.data, mimeType: image.media_type }));

/** Run one turn with resources released when the Effect scope closes. */
export const runPiAgent = (ctx: RunCtx, config: PiAgentConfig): Effect.Effect<void, AgentError> => {
  const sdk = <A>(run: () => Promise<A>): Effect.Effect<A, AgentError> => Effect.tryPromise({
    try: run, catch: (cause) => new AgentError({ provider: config.engine, kind: 'protocol', cause }),
  });
  return Effect.scoped(Effect.gen(function* () {
    const cwd = ctx.cwd || process.cwd();
    let sessionManager: SessionManager | undefined;
    const inputs = yield* makeRunInput(ctx, (pending) => Effect.gen(function* () {
      const reason = ctx.signal.aborted ? 'the run was cancelled' : 'the run failed';
      const text = `Input did not complete because ${reason}:\n${pending.map((input) => input.text || '[image input]').join('\n')}`;
      yield* Effect.sync(() => ctx.emit({ type: 'error', error: `Input did not complete because ${reason}.`, undeliveredInputs: pending }));
      if (sessionManager) yield* Effect.try({
        try: () => {
          const manager = sessionManager!;
          manager.appendCustomEntry('cockpit.undelivered-input', { text, inputs: pending, reason: ctx.signal.aborted ? 'cancelled' : 'failed' });
          // Pi deliberately defers new-file creation until a conversation message.
          // At scope teardown no SDK writer remains: retain the native header and
          // entries even if initialization never reached the first user message.
          const path = manager.getSessionFile();
          if (path && !existsSync(path)) {
            writeFileSync(path, [manager.getHeader(), ...manager.getEntries()].map((entry) => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
          }
        },
        catch: (cause) => new AgentError({ provider: config.engine, kind: 'protocol', cause }),
      }).pipe(Effect.catchAll((error) => Effect.logWarning('Cannot persist undelivered Pi input', error)));
    }));
    const usage = createPiRunUsage();
    const existing = ctx.sessionId ? yield* findPiSession(cwd, ctx.sessionId).pipe(Effect.mapError((cause) => new AgentError({ provider: config.engine, kind: 'session-not-found', cause }))) : undefined;
    if (ctx.sessionId && !existing) return yield* Effect.fail(new AgentError({ provider: config.engine, kind: 'session-not-found', cause: new Error('Pi session not found') }));
    const modelId = String(ctx.params.model);
    const startedAt = Date.now();
    let recordContextOnRequest = false;
    // One per run: a failure repeated across turns is still the same loop.
    const loopGuard = makeFailureLoopGuard();
    const { session, ollamaContext } = yield* Effect.acquireRelease(sdk(async () => {
      const { createAgentSession, createBashToolDefinition, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
      const manager = existing ? await Effect.runPromise(openPiSessionForWrite(existing.path)) : SessionManager.create(cwd, getPiSessionsDir(cwd), { id: ctx.params.newSessionId ?? ctx.currentKey() });
      sessionManager = manager;
      const runtime = await ModelRuntime.create({ authPath: join(PI_AGENT_DIR, 'auth.json'), modelsPath: null, refreshOnCreate: false });
      const resolution = await Effect.runPromise(Effect.either(resolvePiModel(runtime, config, modelId)), { signal: ctx.signal });
      if (resolution._tag === 'Left') throw resolution.left.cause;
      const resolved = resolution.right;
      runtime.registerProvider(config.engine, {
        baseUrl: config.baseUrl, api: 'openai-completions',
        models: [resolved.definition], headers: resolved.providerHeaders,
      });
      await runtime.setRuntimeApiKey(config.engine, config.apiKey);
      const model = runtime.getModel(config.engine, modelId);
      if (!model) throw new Error(`Pi model unavailable: ${config.engine}/${modelId}`);
      const { contextSource } = resolved.capabilities;
      const ollamaContext: OllamaRunContext | undefined = config.engine === 'ollama' && contextSource
        ? { model: model.id, contextWindow: model.contextWindow, contextSource, startedAt }
        : undefined;
      const previousThinking = manager.getBranch().findLast((entry) => entry.type === 'thinking_level_change');
      const thinkingLevel = resolvePiThinking(await piThinkingOptions(model, resolved.capabilities), ctx.params.piThinkingLevel,
        previousThinking?.type === 'thinking_level_change' ? previousThinking.thinkingLevel : undefined);
      if (ctx.images?.length && !model.input.includes('image')) throw new Error(`Model ${modelId} does not support images`);
      // Bound once the session exists; compaction only runs after that.
      const live: { session?: AgentSession } = {};
      const settings = SettingsManager.inMemory({
        compaction: {
          enabled: ctx.params.noHistory !== true,
          // Leave the in-context summary room to fit (see compactionReserveTokens).
          reserveTokens: compactionReserveTokens(model.contextWindow),
        },
        retry: { enabled: true, maxRetries: 2 },
      });
      // The session keeps the environment it started with; changes reach the model as a
      // hidden message at the end of the context, not as a new system prompt (see piEnvironmentSnapshot).
      const current = await currentEnvironment(cwd);
      const tellEnvironment = () => {
        const plan = planEnvironment(manager.getBranch(), current, { isolated: ctx.params.noHistory === true });
        if (plan.update) manager.appendCustomMessageEntry(ENVIRONMENT_UPDATE_MESSAGE, plan.update.text, false, { block: plan.update.block });
        return plan;
      };
      const environment = tellEnvironment();
      if (environment.recordBaseline) manager.appendCustomEntry(ENVIRONMENT_BASELINE_ENTRY, { block: environment.prompt });
      // Task checklist + its state-triggered nudges, fresh per run (see piTodo).
      const todo = await makeTodoExtension();
      const subagents = await Effect.runPromise(makePiSubagentExtension(config, runtime, modelId, ctx.signal, manager.getSessionId(), manager.getSessionFile()!, resolved));
      const resources = new DefaultResourceLoader({
        cwd, agentDir: PI_AGENT_DIR, settingsManager: settings,
        noExtensions: true, noPromptTemplates: true, noThemes: true,
        // Replaces Pi's preamble, tool list, rules and docs; Pi still appends project
        // instructions, skills and the working directory (see piWorkingRules).
        systemPrompt: systemPrompt(environment.prompt),
        extensionFactories: [subagents, todo, (pi) => {
          // Calls a tool makes on its own (parentToolCallId) belong to that tool, not to the model's loop.
          pi.on('tool_result', (event) => {
            if (event.parentToolCallId) return;
            loopGuard.onResult(event.toolName, event.isError, event.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'));
          });
          pi.on('tool_call', (event) => (event.parentToolCallId ? undefined : loopGuard.onCall()));
          if (ctx.params.noHistory) pi.on('context', (event) => ({ messages: event.messages.filter((m) => m.role === 'system' || m.timestamp >= startedAt) }));
          // Reasoning models keep their conclusions in replayed thinking, which Pi's own
          // summary drops; summarize in context instead (see piInContextCompaction).
          pi.on('session_before_compact', async (event) => {
            if (!live.session) return undefined;
            // Pi swallows extension errors (no listener is bound), so record why it falls back.
            const compaction = await summarizeInContext(live.session, event).catch((error: unknown) =>
              Effect.runPromise(Effect.logWarning(`In-context compaction failed; Pi compacts instead: ${error instanceof Error ? error.message : String(error)}`).pipe(Effect.as(undefined))));
            return compaction ? { compaction } : undefined;
          });
          // A compaction inside this run may summarize the update away; tell it again
          // right after, since Pi builds the next request from the session as it is now.
          pi.on('session_compact', () => { tellEnvironment(); });
          if (config.engine === 'ollama') pi.on('before_provider_request', (event) => {
            // The user message is already journaled, so this stays with its turn
            // when a session is forked or edited. Native custom entries stay out of prompts.
            if (recordContextOnRequest && ollamaContext) {
              pi.appendEntry(OLLAMA_RUN_CONTEXT_ENTRY, { model: ollamaContext.model, contextWindow: ollamaContext.contextWindow });
              recordContextOnRequest = false;
            }
            // Ollama endpoints may reject Pi's OpenAI null-content tool messages.
            // Normalize only the wire payload; native history remains unchanged.
            const payload = event.payload as { messages?: Array<{ content?: unknown }> } | null;
            if (!payload || !Array.isArray(payload.messages)) return;
            return { ...payload, messages: payload.messages.map((message) => message.content === null ? { ...message, content: '' } : message) };
          });
        }],
      });
      await resources.reload();
      const selection = manager.buildSessionContext().model;
      const created = await createAgentSession({ cwd, agentDir: PI_AGENT_DIR, modelRuntime: runtime, model,
        sessionManager: manager, settingsManager: settings, resourceLoader: resources,
        thinkingLevel,
        tools: ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'subagent', TODO_TOOL],
        // The SDK erases tool schema generics at its registry boundary.
        customTools: [createBashToolDefinition(cwd, { spawnHook: (spawn) => ({ ...spawn, env: sanitizedSpawnEnv({ COCKPIT_RUN_ID: manager.getSessionId(), COCKPIT_CWD: cwd }, spawn.env) }) }) as unknown as ToolDefinition],
      });
      if (selection && (selection.provider !== model.provider || selection.modelId !== model.id)) await created.session.setModel(model);
      live.session = created.session;
      created.session.setThinkingLevel(thinkingLevel);
      // The SDK only records initial thinking metadata on resume when it is missing.
      const recordedThinking = manager.getBranch().findLast((entry) => entry.type === 'thinking_level_change');
      if (recordedThinking?.type !== 'thinking_level_change' || recordedThinking.thinkingLevel !== created.session.thinkingLevel) manager.appendThinkingLevelChange(created.session.thinkingLevel);
      return { session: created.session, ollamaContext };
    }), ({ session }) => Effect.sync(() => session.dispose()));
    yield* sdk(() => session.bindExtensions({}));
    ctx.rekey(session.sessionManager.getSessionId());
    ctx.emit({ type: 'system', subtype: 'init', session_id: session.sessionManager.getSessionId(), ...(ollamaContext && { ollamaContext }) });
    let currentInputId: string | undefined;
    let awaitingIdentity: { inputId: string; message: unknown } | undefined;
    const bindPersistedInput = () => {
      const pending = awaitingIdentity;
      if (!pending) return;
      const entry = session.sessionManager.getBranch().findLast((entry) => entry.type === 'message' && entry.message === pending.message);
      if (!entry) return;
      Effect.runSync(inputs.delivered(pending.inputId));
      ctx.emit({ type: 'system', subtype: 'input_binding', inputId: pending.inputId, sourceId: entry.id });
      awaitingIdentity = undefined;
    };
    yield* Effect.acquireRelease(Effect.sync(() => session.subscribe((event) => {
      // message_end listeners precede appendMessage; the next event sees its native entry.
      bindPersistedInput();
      if (event.type === 'message_end' && event.message.role === 'user' && currentInputId) {
        awaitingIdentity = { inputId: currentInputId, message: event.message };
        currentInputId = undefined;
      }
      for (const output of piRunEvents(event, cwd)) ctx.emit(output);
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const update = usage.record(event.message);
        if (update) ctx.emit(update);
      }
    })), (unsubscribe) => Effect.sync(unsubscribe));
    // The scoped fiber owns abort and queued input failures; no detached promises.
    yield* Effect.forkScoped(Effect.async<void>((resume) => {
      const stop = () => resume(Effect.void);
      ctx.signal.addEventListener('abort', stop, { once: true });
      if (ctx.signal.aborted) stop();
      return Effect.sync(() => ctx.signal.removeEventListener('abort', stop));
    }).pipe(Effect.andThen(sdk(() => session.abort()))));
    let next = yield* inputs.next;
    while (Option.isSome(next)) {
      if (ctx.signal.aborted) return;
      const input = next.value;
      if (input.images?.length && !session.model?.input.includes('image')) {
        return yield* Effect.fail(new AgentError({ provider: config.engine, kind: 'protocol', cause: new Error(`Model ${modelId} does not support images`) }));
      }
      // Cockpit owns the only input queue. Each prompt starts against an idle Pi
      // session, including inputs accepted while Pi was emitting agent_settled.
      recordContextOnRequest = !!ollamaContext;
      currentInputId = input.inputId;
      if (input.inputId) ctx.emit({ type: 'system', subtype: 'input_started', inputId: input.inputId });
      yield* sdk(() => session.prompt(input.text ?? '', { images: piImages(input.images) })).pipe(Effect.ensuring(Effect.sync(bindPersistedInput)));
      yield* sdk(() => session.waitForIdle());
      if (ctx.signal.aborted) return;
      const loop = loopGuard.stoppedOn();
      if (loop) {
        return yield* Effect.fail(new AgentError({ provider: config.engine, kind: 'protocol', cause: new Error(`Pi run stopped: the same tool failure kept repeating (${loop}). Partial output is retained in history.`) }));
      }
      // Pi may omit a failed recovery from model context. Read the native journal,
      // otherwise a final length stop disappears and this run reports success.
      const entry = session.sessionManager.getBranch().findLast((e) => e.type === 'message' && e.message.role === 'assistant');
      const last = entry?.type === 'message' && entry.message.role === 'assistant' ? entry.message : undefined;
      if (last && last.stopReason !== 'stop') {
        return yield* Effect.fail(new AgentError({ provider: config.engine, kind: 'protocol', cause: new Error(last.errorMessage ?? `Pi response incomplete (stopReason=${last.stopReason}).${session.sessionManager.getBranch().some((e) => e.type === 'context_edit' && e.targetId === entry?.id && e.replacement === null) ? ' Pi excluded this response from subsequent model context.' : ''} Partial output is retained in history.`) }));
      }
      // A clean stop that carries only thinking (e.g. a model looping in its reasoning
      // until the server cuts it) is not an answer either; report it instead of success.
      if (last && !last.content.some((block) => (block.type === 'text' && block.text.trim()) || block.type === 'toolCall')) {
        return yield* Effect.fail(new AgentError({ provider: config.engine, kind: 'protocol', cause: new Error(`Pi response ended with no answer (stopReason=${last.stopReason}, ${last.usage.output} output tokens). Partial output is retained in history.`) }));
      }
      yield* inputs.complete;
      next = yield* inputs.next;
    }
    if (ctx.signal.aborted) return;
    ctx.emit({ type: 'result', subtype: 'success', usage: usage.snapshot(), total_cost_usd: usage.cost() });
  })).pipe(Effect.catchAll((error) => ctx.signal.aborted ? Effect.void : Effect.fail(error)), Effect.withSpan('agent.pi.run'));
};

/** Preserve provider errors across the existing Promise-based runner boundary. */
export async function runPiAgentPromise(ctx: RunCtx, config: PiAgentConfig): Promise<void> {
  const result = await Effect.runPromise(Effect.either(runPiAgent(ctx, config)));
  if (result._tag === 'Left') throw result.left.cause ?? result.left;
}
