// Audited service contracts. Numeric units follow each provider, not model-name heuristics.
import type { ProviderModelConfig } from '@earendil-works/pi-coding-agent';
import type { PiEngine } from '@cockpit/shared-utils';
import type { PiThinkingLevel, PiThinkingOptions } from '../../../shared/piThinking';

export type PiChatDefinition = Extract<ProviderModelConfig, { reasoning: boolean; maxTokens: number }>;
export type PiModelOverride = Pick<PiChatDefinition, 'id' | 'contextWindow' | 'maxTokens' | 'input' | 'reasoning'> & Partial<PiChatDefinition>;
type Compat = NonNullable<PiChatDefinition['compat']>;
export interface PiModelCapabilities {
  contextWindow: number;
  contextSource?: PiThinkingOptions['contextSource'];
  /** Documented maximum entitlement when the default is a lower subscription tier. */
  contextCeiling?: number;
  /** null means the service has not published an independent output maximum. */
  maxOutputTokens: number | null;
  input: ('text' | 'image')[];
  tools: boolean;
  thinking: 'optional' | 'required' | 'none';
  defaultThinking: PiThinkingLevel;
  thinkingBoolean?: boolean;
  compat: Compat;
  thinkingLevelMap?: PiChatDefinition['thinkingLevelMap'];
  /**
   * The temperature Cockpit sends, when the service contract calls for one. Absent means
   * none is sent and the model runs at its service default; sampling belongs to each
   * model's contract, not to the engine that reaches it.
   */
  temperature?: number;
  /** The service accepts only its own sampling; explicit overrides are rejected. */
  samplingFixed?: true;
  source: string;
  verifiedAt: string;
}
export const PI_REQUEST_OUTPUT_BUDGET = 32768;
const verifiedAt = '2026-11-02';
const common: Compat = { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' };
const effort: PiChatDefinition['thinkingLevelMap'] = { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' };
const deepseek = (vision: boolean): PiModelCapabilities => ({
  contextWindow: 1000000, maxOutputTokens: 384000, input: vision ? ['text', 'image'] : ['text'], tools: true,
  thinking: 'optional', defaultThinking: 'high', verifiedAt, temperature: 0,
  source: 'https://api-docs.deepseek.com/quick_start/pricing/',
  compat: { ...common, thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true, supportsStrictMode: true },
  thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
});
const kimi = (contextWindow: number, highspeed = false, contextCeiling = contextWindow): PiModelCapabilities => ({
  contextWindow, contextCeiling, maxOutputTokens: null, input: ['text', 'image'], tools: true,
  thinking: 'required', defaultThinking: 'high', verifiedAt,
  // Thinking-only models reject any temperature but 1 (`invalid temperature: only 1 is
  // allowed for this model`), failing the turn before a token streams.
  samplingFixed: true,
  // Coding Plan does not publish an independent output maximum here. The explicit
  // request budget above is policy, not a claim about the model's maximum output.
  source: 'https://www.kimi.com/code/docs/kimi-code/models.html',
  compat: { ...common, supportsReasoningEffort: !highspeed, thinkingFormat: highspeed ? 'deepseek' : 'openai',
    requiresReasoningContentOnAssistantMessages: !highspeed, supportsMidConvoSystemMessages: true },
  thinkingLevelMap: highspeed ? { off: null, minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null } : effort,
});
const glm = (contextWindow: number, output: number, version: string, required = false, vision = false): PiModelCapabilities => ({
  contextWindow, maxOutputTokens: output, input: vision ? ['text', 'image'] : ['text'], tools: true,
  // Temperature 0 with tools is accepted (verified).
  thinking: required ? 'required' : 'optional', defaultThinking: 'high', verifiedAt, temperature: 0,
  source: `https://docs.z.ai/guides/${vision ? 'vlm' : 'llm'}/${version}`,
  compat: { ...common, thinkingFormat: 'zai', supportsReasoningEffort: required || version === 'glm-5.2', supportsStrictMode: true, zaiToolStream: true },
  thinkingLevelMap: required ? effort : version === 'glm-5.2'
    ? { minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: 'max' }
    : { minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null },
});
/**
 * Ark Coding Plan: limits and input modalities from the plan's model table; thinking from a
 * live probe of every model (2026-12-10): `thinking.type` ('zai' format) switches it, every
 * model accepts reasoning_effort low/high/max, only GLM 5.3 and 5.3 Flash refuse thinking
 * off (400 InvalidParameter), and every model accepts its reasoning replayed on the
 * assistant turn of a tool round. No temperature: the gateway serves several vendors, and
 * Kimi accepts only its own.
 */
const ark = (contextWindow: number, output: number, vision: boolean, thinkingRequired = false): PiModelCapabilities => ({
  contextWindow, maxOutputTokens: output, input: vision ? ['text', 'image'] : ['text'], tools: true,
  thinking: thinkingRequired ? 'required' : 'optional', defaultThinking: 'high', verifiedAt: '2026-12-10',
  source: 'https://docs.volcengine.com/docs/ark/coding-plan-personal-plan-overview',
  compat: { ...common, thinkingFormat: 'zai', supportsReasoningEffort: true, requiresReasoningContentOnAssistantMessages: true },
  thinkingLevelMap: thinkingRequired ? effort : { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
});
// The table writes sizes as "1024K"; read decimally (1024K = 1,024,000), the smaller
// reading, so compaction starts before the real window and never after it.
const K = 1000;
/** Kimi's 256K entry is the documented lower-tier entitlement, enlarged only by live service metadata or an explicit override. */
export const PI_MODEL_CAPABILITIES: Partial<Record<PiEngine, Readonly<Record<string, PiModelCapabilities>>>> = {
  deepseek: { 'deepseek-flash': deepseek(true), 'deepseek-v4-pro': deepseek(false) },
  kimi: { k3: kimi(262144, false, 1048576), 'k3-256k': kimi(262144), 'k3.1-pro': kimi(262144, false, 1048576), 'k3.1-pro-highspeed': kimi(1048576),
    'kimi-for-coding': kimi(1048576), 'kimi-for-coding-highspeed': kimi(262144, true) },
  glm: {
    'glm-4.5': glm(131072, 98304, 'glm-4.5'), 'glm-4.5-air': glm(131072, 98304, 'glm-4.5'),
    'glm-4.6': glm(204800, 131072, 'glm-4.6'), 'glm-4.7': glm(204800, 131072, 'glm-4.7'),
    'glm-5': glm(200000, 131072, 'glm-5'), 'glm-5-turbo': glm(200000, 131072, 'glm-5-turbo'),
    'glm-5.1': glm(200000, 131072, 'glm-5.1'), 'glm-5.2': glm(1000000, 131072, 'glm-5.2'),
    'glm-5.3': glm(1000000, 131072, 'glm-5.3', true),
    'glm-5.3-flash': glm(1000000, 131072, 'glm-5.3-flash', true, true),
    // FlashX shares the documented Flash architecture/capabilities; output ceiling
    // remains unknown until its service contract publishes it (no inferred limit).
    'glm-5.3-flashx': { ...glm(1000000, 131072, 'glm-5.3-flash', true, true), maxOutputTokens: null },
  },
  ark: {
    'deepseek-v4-pro': ark(1024 * K, 384 * K, false), 'deepseek-v4-flash': ark(1024 * K, 384 * K, false),
    'deepseek-v4.1-flash': ark(1024 * K, 384 * K, true), 'deepseek-v4.1-flash-economy': ark(1024 * K, 384 * K, true),
    'glm-5.4': ark(1024 * K, 128 * K, true), 'glm-5.3': ark(1024 * K, 128 * K, false, true), 'glm-5.3-flash': ark(1024 * K, 128 * K, true, true),
    'kimi-k3.1-pro': ark(1024 * K, 1024 * K, true), 'kimi-k3': ark(1024 * K, 128 * K, true), 'kimi-k2.8-preview': ark(1024 * K, 128 * K, true),
    'doubao-seed-evolving': ark(1024 * K, 256 * K, true), 'doubao-seed-2.1-pro': ark(1024 * K, 256 * K, true),
    'doubao-seed-2.1-lite': ark(1024 * K, 256 * K, true), 'doubao-seed-2.0-mini': ark(256 * K, 128 * K, true),
  },
};
export const PI_MODEL_ALIASES: Partial<Record<PiEngine, Readonly<Record<string, string>>>> = {
  deepseek: { 'deepseek-v4-flash': 'deepseek-flash', 'deepseek-v4-flash-vision-exp': 'deepseek-flash' },
  ark: { 'glm-latest': 'glm-5.3' },
};
