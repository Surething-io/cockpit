'use client';

import { useMemo } from 'react';
import { Effect } from 'effect';
import { useEffectQuery } from '@cockpit/effect-react';
import { isApiKeyEngine } from '@cockpit/shared-utils/piEngines';
import { CLAUDE_MODELS, CODEX_MODELS } from './AgentModelTraitsPicker';
import { fetchOllamaModelsRaw, loadAgyModels, loadEngineModels } from './effect/agentClient';
import { GROK_MODEL_CATALOG } from '../shared/grokModels';
import { formatModelLabel } from './modelLabel';

export interface ModelOption {
  value: string;
  label: string;
}

/**
 * The models each engine's chat picker offers, as one flat list for forms. Reads
 * the same sources: the built-in Claude / Codex / Grok tables, the Antigravity
 * account, the installed Ollama models (never starting Ollama for a form), and
 * the provider list behind an API key. A source that fails yields no entries,
 * so the caller still offers the engine default.
 */
const modelsOf = (engine: string): Effect.Effect<ModelOption[]> => {
  const known = (models: ReadonlyArray<{ id: string; label?: string }>) =>
    models.map(m => ({ value: m.id, label: m.label || formatModelLabel(m.id) }));
  const fetched = engine === 'agy' ? loadAgyModels().pipe(Effect.map(c => known(c.models)))
    : engine === 'ollama' ? fetchOllamaModelsRaw().pipe(Effect.map(r => r._tag === 'ok' ? r.models.map(m => ({ value: m.name, label: m.name })) : []))
      : isApiKeyEngine(engine) ? loadEngineModels(engine).pipe(Effect.map(r => known(r.models)))
        : Effect.succeed(
          engine === 'claude' ? known(CLAUDE_MODELS)
            : engine === 'codex' ? known(CODEX_MODELS)
              : engine === 'grok' ? known(GROK_MODEL_CATALOG.models) : [],
        );
  return fetched.pipe(Effect.orElseSucceed(() => [] as ModelOption[]));
};

/** Engine default first, then the engine's models; `current` stays listed even if unknown. */
export function useEngineModelOptions(engine: string, current: string, defaultLabel: string): ModelOption[] {
  const query = useEffectQuery(useMemo(() => modelsOf(engine), [engine]), [engine]);
  return useMemo(() => {
    const models = query.status === 'success' ? query.data : [];
    const extra = current && !models.some(m => m.value === current) ? [{ value: current, label: current }] : [];
    return [{ value: '', label: defaultLabel }, ...extra, ...models];
  }, [query, current, defaultLabel]);
}
