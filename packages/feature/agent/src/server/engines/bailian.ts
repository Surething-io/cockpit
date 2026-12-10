import { bailianApiKey } from './credentials';
import { makeAnthropicCompatSpec, type AnthropicCompatProvider } from './anthropicCompat';

/**
 * Alibaba Cloud Bailian (百炼) Token Plan, executed by the Pi SDK.
 * https://help.aliyun.com/zh/model-studio/token-plan-personal-overview
 *
 * The plan has its own OpenAI-compatible host and its own `sk-sp-` key; neither works
 * with Bailian's pay-as-you-go endpoint, and calls never fall back to pay-as-you-go —
 * an exhausted plan answers 429 insufficient_quota. The personal edition is served from
 * Beijing only. Its models are the audited entries in piModelCapabilities.
 */
export const BAILIAN_OPENAI_BASE_URL = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
const DEFAULT_MODEL = 'qwen4-max';

/** Exported for the endpoint test — the values below are what actually ships. */
export const bailianProvider: AnthropicCompatProvider = {
  name: 'bailian',
  label: 'Bailian',
  endpoints: { openAiBaseUrl: BAILIAN_OPENAI_BASE_URL },
  defaultModel: DEFAULT_MODEL,
  apiKey: bailianApiKey,
};

export const bailianSpec = makeAnthropicCompatSpec(bailianProvider);
