// Browser-safe Pi provider identities, independent of native session paths.

/**
 * Pi engines configured by an API key: every Pi engine but the local Ollama. This list is
 * the registry the client and session.json derive from — adding an engine here is what
 * gives it a model slot on every tab and a model map in session.json.
 */
export const API_KEY_ENGINES = ['deepseek', 'kimi', 'glm', 'ark', 'bailian'] as const;
export type ApiKeyEngine = typeof API_KEY_ENGINES[number];

export const PI_ENGINES = ['ollama', ...API_KEY_ENGINES] as const;
export type PiEngine = typeof PI_ENGINES[number];

/** Whether a provider uses the embedded Pi runtime. */
export function isPiEngine(engine: string | undefined | null): engine is PiEngine {
  return PI_ENGINES.some((candidate) => candidate === engine);
}

/** Whether a provider is one of the API-key Pi engines. */
export function isApiKeyEngine(engine: string | undefined | null): engine is ApiKeyEngine {
  return API_KEY_ENGINES.some((candidate) => candidate === engine);
}

/** One session's chosen model per API-key engine, as a tab holds it. */
export type EngineModels = Partial<Record<ApiKeyEngine, string>>;

/**
 * session.json keeps one map per engine, sessionId → model (`deepseekModels`,
 * `kimiModels`, …). The names predate this registry and are kept as they are, so existing
 * files read unchanged; they are derived here rather than spelled out per engine.
 */
export type EngineModelMapKey = `${ApiKeyEngine}Models`;
export type EngineModelMaps = Partial<Record<EngineModelMapKey, Record<string, string>>>;

export const engineModelMapKey = (engine: ApiKeyEngine): EngineModelMapKey => `${engine}Models`;

/** A session's models from session.json's per-engine maps; empty entries are skipped. */
export function readEngineModels(maps: EngineModelMaps | undefined, sessionId: string): EngineModels {
  const models: EngineModels = {};
  for (const engine of API_KEY_ENGINES) {
    const model = maps?.[engineModelMapKey(engine)]?.[sessionId];
    if (model) models[engine] = model;
  }
  return models;
}

/** Record a session's models into per-engine maps (created as needed). */
export function writeEngineModels(maps: EngineModelMaps, sessionId: string, models: EngineModels | undefined): void {
  for (const engine of API_KEY_ENGINES) {
    const model = models?.[engine];
    if (!model) continue;
    (maps[engineModelMapKey(engine)] ??= {})[sessionId] = model;
  }
}
