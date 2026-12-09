import { Effect } from 'effect';
import { resolveOllamaConnection } from '@cockpit/shared-utils';
import { OLLAMA_TRAITS_BATCH_SIZE, sameOllamaModel, type OllamaModelTraits, type PiContextLimit } from '../shared/piThinking';
import { ollamaThinkingValues } from './piThinkingLive';

const isContextLength = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function ollamaServingContext(info: Record<string, unknown>): PiContextLimit | undefined {
  const contextWindow = info.serving_context_length;
  return isContextLength(contextWindow) ? { contextWindow, contextSource: 'serving' } : undefined;
}

export function ollamaConfiguredContext(info: Record<string, unknown>): PiContextLimit | undefined {
  const params = typeof info.parameters === 'string' ? info.parameters : '';
  const value = Number(params.match(/(?:^|\n)num_ctx\s+(\d+)/)?.[1]);
  if (!isContextLength(value)) return undefined;
  const modelInfo = info.model_info as Record<string, unknown> | undefined;
  const architecture = modelInfo?.['general.architecture'];
  const ceiling = typeof architecture === 'string' ? modelInfo?.[`${architecture}.context_length`] : undefined;
  return { contextWindow: isContextLength(ceiling) ? Math.min(value, ceiling) : value, contextSource: 'configured' };
}

/** Call only after our own successful load. The shared runner list is still a snapshot. */
export function ollamaProbedContext(state: Record<string, unknown> | undefined, id: string): PiContextLimit | undefined {
  if (!Array.isArray(state?.models)) return undefined;
  for (const runner of state.models) {
    if (!runner || !isContextLength(runner.context_length)) continue;
    if ([runner.name, runner.model].some((name) => typeof name === 'string' && sameOllamaModel(name, id))) {
      return { contextWindow: runner.context_length, contextSource: 'probe' };
    }
  }
}

// The picker reads lightweight metadata only. Loading every installed model
// would consume VRAM and displace models that are being used for chat.
export const readOllamaCatalogTraits = (modelIds: readonly string[], requestSignal?: AbortSignal) => Effect.gen(function* () {
  const connection = yield* Effect.promise(() => resolveOllamaConnection());
  const read = (path: string, body?: object) => Effect.tryPromise(async (signal) => {
    const deadline = AbortSignal.timeout(3000);
    const signals = requestSignal ? [signal, requestSignal, deadline] : [signal, deadline];
    const response = await fetch(`${connection.baseUrl}${path}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${connection.apiKey || 'ollama'}`, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.any(signals),
    });
    if (!response.ok) throw new Error(`Ollama metadata request returned HTTP ${response.status}`);
    return await response.json() as Record<string, unknown>;
  }).pipe(Effect.orElseSucceed(() => undefined));
  const traits = yield* Effect.forEach(modelIds, (model) => read('/api/show', { model }), { concurrency: OLLAMA_TRAITS_BATCH_SIZE });
  return traits.map((info): OllamaModelTraits => {
    if (!info) return {};
    const context = ollamaServingContext(info) ?? ollamaConfiguredContext(info);
    const values = ollamaThinkingValues(info, Array.isArray(info.capabilities) && info.capabilities.includes('thinking'));
    const thinkingLevels = [...new Set(values.flatMap((value) => value === true ? ['On'] : value === false || value === 'none' || value === 'off' ? ['Off'] : typeof value === 'string' ? [value] : []))];
    return { ...context, thinkingLevels };
  });
});
