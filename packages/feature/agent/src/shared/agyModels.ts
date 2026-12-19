export interface AgyModelOption {
  id: string;
  label: string;
  reasoning: Array<{ id: string; label: string }>;
  defaultReasoning?: string;
}

export interface AgyModelCatalog {
  models: AgyModelOption[];
  defaultModel: string;
}

/** Sentinel for "whatever the account's Antigravity default is"; never sent to the CLI. */
export const AGY_DEFAULT_MODEL = 'agy-default';
export const AGY_DEFAULT_REASONING = 'high';

const REASONING_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High' };
const REASONING_ORDER = ['low', 'medium', 'high', 'xhigh'];

/**
 * `agy models` prints one `<id>\t<name>` line per model × thinking level, e.g.
 * `gemini-helium-high\tGemini Helium (High)`. Fold those into one entry per model with its
 * levels, which is how the ACP session exposes them (`model` + `thought_level` options).
 */
export function parseAgyModels(output: string): AgyModelCatalog {
  const byModel = new Map<string, { label: string; levels: Set<string> }>();
  for (const line of output.split('\n')) {
    const [id, name] = line.split('\t').map((part) => part?.trim());
    if (!id || !name || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) continue;
    const match = id.match(/^(.*)-(low|medium|high|xhigh)$/);
    const base = match ? match[1] : id;
    const entry = byModel.get(base) ?? { label: name.replace(/\s*\([^)]*\)\s*$/, ''), levels: new Set<string>() };
    if (match) entry.levels.add(match[2]);
    byModel.set(base, entry);
  }
  const models = [...byModel].map(([id, { label, levels }]) => {
    const reasoning = REASONING_ORDER.filter((level) => levels.has(level)).map((level) => ({ id: level, label: REASONING_LABELS[level] }));
    return {
      id, label, reasoning,
      ...(reasoning.length ? { defaultReasoning: levels.has(AGY_DEFAULT_REASONING) ? AGY_DEFAULT_REASONING : reasoning[0].id } : {}),
    };
  });
  return { models, defaultModel: models[0]?.id ?? AGY_DEFAULT_MODEL };
}
