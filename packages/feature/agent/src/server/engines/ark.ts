import { arkApiKey } from './credentials';
import { makeAnthropicCompatSpec, type AnthropicCompatProvider } from './anthropicCompat';

/**
 * Volcengine Ark (火山方舟) Coding Plan, executed by the Pi SDK.
 * https://docs.volcengine.com/docs/ark/coding-plan-personal-ai-other-tools
 *
 * The Coding Plan has its own OpenAI-compatible path. The key is an ordinary Ark API
 * key, so the path is what decides billing: the general endpoint (/api/v3) accepts the
 * same key but charges pay-as-you-go instead of drawing on the plan. Only this path is
 * ever used. Without an active plan this path refuses the call (400 InvalidSubscription,
 * verified) rather than billing it, so a key can never run up pay-as-you-go charges here. The plan documents no /models listing;
 * the models it serves are the audited entries in piModelCapabilities.
 */
export const ARK_OPENAI_BASE_URL = 'https://ark.cn-beijing.volces.com/api/coding/v3';
const DEFAULT_MODEL = 'deepseek-v4-pro';

/** Exported for the endpoint test — the values below are what actually ships. */
export const arkProvider: AnthropicCompatProvider = {
  name: 'ark',
  label: 'Ark',
  endpoints: { openAiBaseUrl: ARK_OPENAI_BASE_URL },
  defaultModel: DEFAULT_MODEL,
  apiKey: arkApiKey,
  // A gateway for several vendors, each with its own sampling contract (Kimi accepts only
  // temperature 1.0). Send none and let every model use its service default.
  builtinTemperature: null,
};

export const arkSpec = makeAnthropicCompatSpec(arkProvider);
