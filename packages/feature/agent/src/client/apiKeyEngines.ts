/**
 * Everything the UI needs to know about one API-key engine, in one table.
 *
 * The engines differ only in data (a name, a key page, a default model, how they report
 * what the key has left), not in behaviour, so every screen reads this table instead of
 * naming engines one by one. Typed as a full Record over API_KEY_ENGINES: a new engine
 * fails to compile until it has an entry here.
 */
import { API_KEY_ENGINES, type ApiKeyEngine } from '@cockpit/shared-utils/piEngines';

export { API_KEY_ENGINES, isApiKeyEngine, readEngineModels, writeEngineModels, type ApiKeyEngine, type EngineModels, type EngineModelMaps } from '@cockpit/shared-utils/piEngines';

export interface ApiKeyEngineUi {
  /** Human-readable provider name, used in every label and tooltip. */
  label: string;
  /** Console page where keys are created — the field links straight to it. */
  apiKeysUrl: string;
  /** Listing endpoint, quoted in the picker's empty-state message. */
  modelsEndpoint: string;
  /**
   * The model a new tab starts on. Decided at creation, so the session persists a model
   * from its first run and the picker has a value before any round trip.
   */
  defaultModel: string;
  /** What the key has left: a prepaid balance, a subscription quota, or nothing exposed. */
  allowance: 'balance' | 'quota' | 'none';
  /**
   * The provider's page for the plan (usage detail, renewal), linked next to the allowance.
   * The only view of the allowance at all when the provider exposes no API for it.
   */
  consoleUrl?: string;
  /**
   * Providers served from more than one host. The same key works on all of them, so this
   * is a routing preference: the UI language picks the initial one.
   */
  regions?: { id: string; label: string; hint: string }[];
}

export const API_KEY_ENGINE_UI: Record<ApiKeyEngine, ApiKeyEngineUi> = {
  deepseek: {
    label: 'DeepSeek',
    apiKeysUrl: 'https://platform.deepseek.com/api_keys',
    modelsEndpoint: '/v1/models',
    defaultModel: 'deepseek-v4-pro',
    allowance: 'balance',
  },
  kimi: {
    label: 'Kimi',
    apiKeysUrl: 'https://www.kimi.com/code/console',
    modelsEndpoint: '/coding/v1/models',
    defaultModel: 'k3',
    allowance: 'quota',
    consoleUrl: 'https://www.kimi.com/code/console',
  },
  glm: {
    label: 'GLM',
    apiKeysUrl: 'https://bigmodel.cn/apikey/platform',
    modelsEndpoint: '/coding/paas/v4/models',
    defaultModel: 'glm-5.3',
    allowance: 'quota',
    consoleUrl: 'https://bigmodel.cn/coding-plan/personal/usage',
    regions: [
      { id: 'cn', label: '中国大陆', hint: 'open.bigmodel.cn' },
      { id: 'global', label: 'International', hint: 'api.z.ai' },
    ],
  },
  ark: {
    label: 'Ark',
    // The Coding Plan docs send users to the ordinary Ark key page: the endpoint, not the
    // key, decides that a call draws on the plan.
    apiKeysUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey',
    modelsEndpoint: '/api/ark/models (Coding Plan model table)',
    defaultModel: 'deepseek-v4-pro',
    // The plan exposes no quota API; its console page is the only view of what is left.
    allowance: 'none',
    consoleUrl: 'https://ark.volcengine.com/region:cn-beijing/subscription/coding-plan',
  },
  bailian: {
    label: 'Bailian',
    // Token Plan keys (sk-sp-…) are created on the plan's own page, not Bailian's general key page.
    apiKeysUrl: 'https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal',
    modelsEndpoint: '/api/bailian/models (Token Plan model table)',
    defaultModel: 'qwen4-max',
    // Credits are shown only on the plan page; there is no quota API.
    allowance: 'none',
    consoleUrl: 'https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal',
  },
};

/** Every API-key engine, in registry order. */
export const API_KEY_ENGINE_IDS: readonly ApiKeyEngine[] = API_KEY_ENGINES;
