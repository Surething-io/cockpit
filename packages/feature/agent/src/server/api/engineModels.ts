/**
 * The model lists of the engines that run on an API key: /api/<engine>/models each,
 * and all of them through /api/models.
 *
 * Live rather than hardcoded: both providers ship new models without a cockpit
 * release, and their OpenAI-compatible /models is the only listing API either of
 * them exposes.
 *
 * The metadata fields are optional because the providers report different amounts
 * of it: DeepSeek and GLM return bare ids, Kimi also returns display names, context
 * windows and thinking-effort defaults. The picker shows whatever it gets; nothing
 * beyond the id is persisted.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { AgentError } from '@cockpit/effect-core';
import { deepseekApiKey, glmApiKey, kimiApiKey, type ApiKeyStore } from '../engines/credentials';
import { readEngineEndpoints } from '../engines/anthropicCompat';
import { glmProvider } from '../engines/glm';
import { KIMI_OPENAI_BASE_URL } from '../engines/kimi';
import { agentErrorKind, getJsonWithKey } from './engineHttp';
import { PI_MODEL_CAPABILITIES } from '../engines/shared/piModelCapabilities';
import type { ApiKeyEngine } from '@cockpit/shared-utils/piEngines';

export interface EngineModelInfo {
  id: string;
  /** Human-readable name when the provider has one, else the picker shows the id. */
  label?: string;
  /** Context window, shown next to the id in the picker when the provider reports one. */
  contextTokens?: number;
  /** Default thinking effort, when the provider reports one. */
  effort?: string;
}

interface RawModel {
  id?: string;
  display_name?: string;
  context_length?: number;
  think_efforts?: { support?: boolean; default_effort?: string };
}

function toModelInfo(m: RawModel): EngineModelInfo | null {
  if (!m.id) return null;
  const effort = m.think_efforts?.support ? m.think_efforts.default_effort : undefined;
  return {
    id: m.id,
    ...(m.display_name && { label: m.display_name }),
    ...(typeof m.context_length === 'number' && { contextTokens: m.context_length }),
    ...(effort && { effort }),
  };
}

interface KeyedModels {
  /** AgentError provider tag. */
  provider: 'deepseek' | 'kimi' | 'glm';
  /** Human-readable name for the "not configured" message. */
  label: string;
  /** A thunk for providers whose host depends on settings (GLM's region). */
  url: string | (() => Promise<string>);
  store: ApiKeyStore;
  /** Model ids that remain valid for existing sessions but should not be offered anew. */
  hiddenModelIds?: readonly string[];
}

const keyedModels = (opts: KeyedModels): Effect.Effect<EngineModelInfo[], AgentError> => Effect.tryPromise({
  try: async () => {
    const data = await getJsonWithKey<{ data?: RawModel[] }>({
      url: typeof opts.url === 'string' ? opts.url : await opts.url(),
      store: opts.store,
      label: opts.label,
    });
    const hiddenIds = new Set(opts.hiddenModelIds);
    return (data.data || [])
      .map(toModelInfo)
      .filter((m): m is EngineModelInfo => !!m && !hiddenIds.has(m.id));
  },
  catch: (cause) =>
    new AgentError({ provider: opts.provider, kind: agentErrorKind(cause), cause }),
});

/**
 * A plan that documents no /models listing (Ark, Bailian): the list is the audited
 * capability table, since a model outside it could not run anyway — its limits would be
 * unknown.
 */
const tableModels = (engine: ApiKeyEngine, hiddenModelIds: readonly string[] = []): Effect.Effect<EngineModelInfo[]> => {
  const hidden = new Set(hiddenModelIds);
  return Effect.sync(() => Object.entries(PI_MODEL_CAPABILITIES[engine] ?? {})
    .filter(([id]) => !hidden.has(id))
    .map(([id, caps]): EngineModelInfo => ({ id, contextTokens: caps.contextWindow })));
};

/** The models of each engine that runs on an API key, as its picker offers them. */
export const API_KEY_MODELS: Record<ApiKeyEngine, Effect.Effect<EngineModelInfo[], AgentError>> = {
  deepseek: keyedModels({
    provider: 'deepseek', label: 'DeepSeek', store: deepseekApiKey,
    url: 'https://api.deepseek.com/v1/models',
  }),
  // Which models a key may call depends on its membership tier. Legacy coding ids remain
  // runnable for saved sessions but are no longer offered.
  kimi: keyedModels({
    provider: 'kimi', label: 'Kimi', store: kimiApiKey,
    url: `${KIMI_OPENAI_BASE_URL}/models`,
    hiddenModelIds: ['kimi-for-coding', 'kimi-for-coding-highspeed'],
  }),
  // The host follows the configured region (open.bigmodel.cn or api.z.ai): the list must be
  // of whichever one the user's runs will actually hit. GLM reports bare ids only.
  glm: keyedModels({
    provider: 'glm', label: 'GLM', store: glmApiKey,
    url: async () => `${(await readEngineEndpoints(glmProvider)).openAiBaseUrl}/models`,
  }),
  // Retired from the plan, or closed to new users ahead of it. Their capability entries stay,
  // so a saved session reaches the plan and gets its answer rather than a local refusal.
  // https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-personal-model-deprecation
  ark: tableModels('ark', [
    'kimi-k3', // offline 2026-11-25
    'glm-5.3', // offline 2027-01-05
    'deepseek-v4-flash', // offline 2027-01-06
    'kimi-k2.8-preview', // offline 2027-01-06
  ]),
  bailian: tableModels('bailian'),
};

export const apiKeyModelsRoute = (engine: ApiKeyEngine) =>
  handler(() => API_KEY_MODELS[engine].pipe(Effect.map((models) => ok({ models }))));
