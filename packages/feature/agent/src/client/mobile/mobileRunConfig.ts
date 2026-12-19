import type {
  ChatEngine,
  ClaudeEffort,
  ClaudeModelId,
  CodexModelId,
  CodexReasoningEffort,
} from '../types';
import type { SessionEngineState } from '../effect/agentClient';
import { API_KEY_ENGINE_UI, isApiKeyEngine, readEngineModels, writeEngineModels, type EngineModels } from '../apiKeyEngines';

/**
 * Everything the mobile chat sends a turn with, per session. The same fields the
 * desktop keeps on TabInfo and persists into the project's session.json maps —
 * mobile reads and writes those maps directly so a session picked up on the phone
 * runs on what it ran on at the desk, and a model chosen on the phone sticks.
 */
export interface MobileRunConfig {
  engine?: ChatEngine;
  ollamaModel?: string;
  /** Model per API-key engine, persisted as session.json's per-engine maps. */
  engineModels?: EngineModels;
  claudeModel?: ClaudeModelId;
  claudeEffort?: ClaudeEffort;
  claudeFastMode?: boolean;
  claudeThinking?: boolean;
  codexModel?: CodexModelId;
  codexReasoningEffort?: CodexReasoningEffort;
  grokModel?: string;
  grokReasoningEffort?: string;
  agyModel?: string;
  agyReasoningEffort?: string;
}

/** Field → session.json map name. One table, so read and write cannot drift apart. */
const MAP_KEYS = {
  engine: 'engines',
  ollamaModel: 'ollamaModels',
  claudeModel: 'claudeModels',
  claudeEffort: 'claudeEfforts',
  claudeFastMode: 'claudeFastModes',
  claudeThinking: 'claudeThinkings',
  codexModel: 'codexModels',
  codexReasoningEffort: 'codexReasoningEfforts',
  grokModel: 'grokModels',
  grokReasoningEffort: 'grokReasoningEfforts',
  agyModel: 'agyModels',
  agyReasoningEffort: 'agyReasoningEfforts',
} as const satisfies Record<Exclude<keyof MobileRunConfig, 'engineModels'>, keyof SessionEngineState>;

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
  const engineModels = readEngineModels(state, sessionId);
  if (Object.keys(engineModels).length) out.engineModels = engineModels;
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
  const state = out as SessionEngineState;
  writeEngineModels(state, sessionId, config.engineModels);
  return state;
}

/**
 * Model a brand-new chat starts on, per engine — the same seeds the desktop's
 * new-tab handlers use (useTabState), so a chat begun on the phone is configured
 * like one begun at the desk. Ollama is absent on purpose: its ids are whatever the
 * machine pulled, so its seed comes from /api/ollama/default-model instead.
 */
export function newChatRunConfig(engine: ChatEngine): MobileRunConfig {
  if (isApiKeyEngine(engine)) return { engine, engineModels: { [engine]: API_KEY_ENGINE_UI[engine].defaultModel } };
  return { engine };
}
