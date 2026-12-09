export const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type PiThinkingLevel = typeof PI_THINKING_LEVELS[number];

export interface PiContextLimit {
  contextWindow: number;
  contextSource: 'serving' | 'probe' | 'recorded' | 'configured';
}

/** The budget used by Pi for a run, with the source it was derived from. */
export interface OllamaRunContext extends PiContextLimit {
  model: string;
  startedAt: number;
}

export const OLLAMA_RUN_CONTEXT_ENTRY = 'cockpit.ollama-run-context';

export interface PiThinkingOptions extends Partial<PiContextLimit> {
  mode: 'optional' | 'required' | 'none';
  levels: PiThinkingLevel[];
  defaultLevel: PiThinkingLevel;
  selectedLevel: PiThinkingLevel;
  labels: Partial<Record<PiThinkingLevel, string>>;
}

export interface OllamaModelTraits extends Partial<PiContextLimit> {
  thinkingLevels?: string[];
}

export interface OllamaModelTraitRow extends OllamaModelTraits {
  name: string;
}

export const OLLAMA_TRAITS_BATCH_SIZE = 4;

export function sameOllamaModel(left: string, right: string): boolean {
  return left.replace(/:latest$/, '') === right.replace(/:latest$/, '');
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`;
  return String(tokens);
}
