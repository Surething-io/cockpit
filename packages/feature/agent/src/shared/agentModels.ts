/**
 * The Claude and Codex models Cockpit offers, with the efforts each supports. Read by the
 * chat picker and by /api/models (`cockpit model list`).
 */
import type { ClaudeEffort, ClaudeModelId, CodexModelId, CodexReasoningEffort } from '../client/types';

export const CLAUDE_MODELS: ReadonlyArray<{
  id: ClaudeModelId;
  label: string;
  effort?: ReadonlyArray<ClaudeEffort>;
  defaultEffort?: ClaudeEffort;
  thinking?: boolean;
  fast?: boolean;
}> = [
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    defaultEffort: 'medium',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    // Claude Code's own default for Sonnet 5.5 is `medium`, like Opus 5.5.
    defaultEffort: 'medium',
  },
  {
    id: 'claude-sonnet-5',
    label: 'Claude Sonnet 5',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'],
    defaultEffort: 'high',
  },
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    // `medium`, like Opus 5.5. No `fast`: Claude Code runs Opus 5.6 at standard
    // speed even with /fast on; fast mode stays an Opus 5.5 feature.
    defaultEffort: 'medium',
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    // `medium`, not `high`: Opus 5.5 / 5.6 are the Opus models whose own
    // default is a step lower, and Claude Code follows it. A top-level
    // `effortLevel` deliberately does not carry over to this model.
    defaultEffort: 'medium',
    fast: true,
  },
  {
    id: 'claude-opus-5',
    label: 'Claude Opus 5',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    defaultEffort: 'high',
    fast: true,
  },
  {
    id: 'claude-fable-5-1',
    label: 'Claude Fable 5.1',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    defaultEffort: 'high',
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    effort: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultrathink'],
    defaultEffort: 'medium',
  },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', thinking: true },
];

/**
 * The catalogue id behind a model name from the user's own config, which may carry a
 * context-window or date suffix (`claude-opus-5-6[1m]`, `claude-haiku-4-5-20251001`).
 * Aliases (`opus`) come back unchanged: which version they run is up to Claude Code.
 */
export function bareClaudeModelId(model: string): string {
  return model.trim().replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '');
}

/**
 * Efforts offered for a Claude model the catalogue does not know, such as an alias. No
 * `xhigh` or `ultracode`: not every model has them, and the engine would run another
 * effort than the one shown.
 */
export const GENERIC_CLAUDE_EFFORTS: ReadonlyArray<ClaudeEffort> = ['low', 'medium', 'high', 'max', 'ultrathink'];

export const CODEX_MODELS: ReadonlyArray<{
  id: CodexModelId;
  label: string;
  reasoning: ReadonlyArray<CodexReasoningEffort>;
  defaultReasoning: CodexReasoningEffort;
}> = [
  // Model order and supported efforts mirror the Codex model catalog; Cockpit
  // defaults Sol and Astra models to high and other GPT models to medium.
  // Ultra enables automatic delegation and is encoded as an effort by Codex.
  // Luna does not support ultra. GPT-6.3 Astra also offers a `persistent`
  // effort (long-running work with its own deadline/budget); not exposed yet.
  {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'medium',
  },
  {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoning: 'medium',
  },
  {
    id: 'gpt-5.6-sol',
    label: 'GPT-5.6 Sol',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'high',
  },
  {
    id: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultReasoning: 'medium',
  },
  {
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna',
    reasoning: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoning: 'medium',
  },
];
