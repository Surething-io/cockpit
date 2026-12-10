import type {
  ChatEngine,
  ClaudeEffort,
  ClaudeModelId,
  CodexModelId,
  CodexReasoningEffort,
  EngineModelId,
} from '../types';
import type { SessionEngineState } from '../effect/agentClient';

/**
 * Everything the mobile chat sends a turn with, per session. The same fields the
 * desktop keeps on TabInfo and persists into the project's session.json maps —
 * mobile reads and writes those maps directly so a session picked up on the phone
 * runs on what it ran on at the desk, and a model chosen on the phone sticks.
 */
export interface MobileRunConfig {
  engine?: ChatEngine;
  ollamaModel?: string;
  deepseekModel?: EngineModelId;
  kimiModel?: EngineModelId;
  glmModel?: EngineModelId;
  arkModel?: EngineModelId;
  claudeModel?: ClaudeModelId;
  claudeEffort?: ClaudeEffort;
  claudeFastMode?: boolean;
  claudeThinking?: boolean;
  codexModel?: CodexModelId;
  codexReasoningEffort?: CodexReasoningEffort;
  grokModel?: string;
  grokReasoningEffort?: string;
}

/** Field → session.json map name. One table, so read and write cannot drift apart. */
const MAP_KEYS = {
  engine: 'engines',
  ollamaModel: 'ollamaModels',
  deepseekModel: 'deepseekModels',
  kimiModel: 'kimiModels',
  glmModel: 'glmModels',
  arkModel: 'arkModels',
  claudeModel: 'claudeModels',
  claudeEffort: 'claudeEfforts',
  claudeFastMode: 'claudeFastModes',
  claudeThinking: 'claudeThinkings',
  codexModel: 'codexModels',
  codexReasoningEffort: 'codexReasoningEfforts',
  grokModel: 'grokModels',
  grokReasoningEffort: 'grokReasoningEfforts',
} as const satisfies Record<keyof MobileRunConfig, keyof SessionEngineState>;

type Field = keyof typeof MAP_KEYS;
const FIELDS = Object.keys(MAP_KEYS) as Field[];

/** One session's slice of the persisted maps. Missing entries stay undefined. */
export function runConfigFromState(state: SessionEngineState, sessionId: string): MobileRunConfig {
  const out: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const map = state[MAP_KEYS[field]] as Record<string, unknown> | undefined;
    const value = map?.[sessionId];
    if (value !== undefined) out[field] = value;
  }
  return out as MobileRunConfig;
}

/** The maps to POST for one session. Undefined fields are left out (the server keeps
 *  whatever it already had for them). */
export function runConfigToState(sessionId: string, config: MobileRunConfig): SessionEngineState {
  const out: Record<string, Record<string, unknown>> = {};
  for (const field of FIELDS) {
    const value = config[field];
    if (value !== undefined) out[MAP_KEYS[field]] = { [sessionId]: value };
  }
  return out as SessionEngineState;
}

/**
 * Model a brand-new chat starts on, per engine — the same seeds the desktop's
 * new-tab handlers use (useTabState), so a chat begun on the phone is configured
 * like one begun at the desk. Ollama is absent on purpose: its ids are whatever the
 * machine pulled, so its seed comes from /api/ollama/default-model instead.
 */
export function newChatRunConfig(engine: ChatEngine): MobileRunConfig {
  switch (engine) {
    case 'kimi': return { engine, kimiModel: 'k3' };
    case 'glm': return { engine, glmModel: 'glm-5.3' };
    case 'ark': return { engine, arkModel: 'deepseek-v4-pro' };
    case 'deepseek': return { engine, deepseekModel: 'deepseek-v4-pro' };
    default: return { engine };
  }
}
