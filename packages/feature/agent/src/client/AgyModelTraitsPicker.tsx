'use client';

import { useMemo } from 'react';
import { useEffectQuery } from '@cockpit/effect-react';
import { TraitSelect } from './AgentModelTraitsPicker';
import { EngineIcon } from './engineAccents';
import { formatModelLabel } from './modelLabel';
import { loadAgyModels } from './effect/agentClient';
import { AGY_DEFAULT_MODEL, AGY_DEFAULT_REASONING } from '../shared/agyModels';

interface Props {
  model?: string;
  reasoningEffort?: string;
  onModelChange?: (model: string) => void;
  onReasoningEffortChange?: (effort: string) => void;
}

/** Antigravity's models depend on the account's plan, so the list comes from the CLI. */
export function AgyModelTraitsPicker(props: Props) {
  const query = useEffectQuery(useMemo(() => loadAgyModels(), []), []);
  const catalog = query.status === 'success' ? query.data : undefined;
  if (!catalog) {
    const message = query.status === 'error' ? `Antigravity models unavailable: ${String((query.error as { message?: string })?.message ?? query.error)}` : 'Loading Antigravity models…';
    return <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" data-agent-model-traits title={message} data-testid="agy-model-picker">
      <EngineIcon engine="agy" />
      <span className="truncate">{props.model && props.model !== AGY_DEFAULT_MODEL ? formatModelLabel(props.model) : 'Antigravity'}</span>
      {query.status === 'error' && <span aria-hidden>!</span>}
    </div>;
  }
  const selected = props.model && props.model !== AGY_DEFAULT_MODEL ? props.model : catalog.defaultModel;
  const descriptor = catalog.models.find((model) => model.id === selected);
  const models = catalog.models.map((model) => ({ id: model.id, label: model.label, defaultValue: model.id === catalog.defaultModel }));
  if (!models.some((model) => model.id === selected)) models.unshift({ id: selected, label: formatModelLabel(selected), defaultValue: false });
  const reasoning = descriptor?.reasoning ?? [];
  const defaultEffort = descriptor?.defaultReasoning ?? AGY_DEFAULT_REASONING;
  const effort = reasoning.some((option) => option.id === props.reasoningEffort) ? props.reasoningEffort! : defaultEffort;
  return <div className="flex min-w-0 items-center gap-1" data-agent-model-traits>
    <TraitSelect title="Model" selected={selected} value={descriptor?.label ?? models.find((model) => model.id === selected)!.label} items={models}
      onSelect={(model) => {
        props.onModelChange?.(model);
        props.onReasoningEffortChange?.(catalog.models.find((candidate) => candidate.id === model)?.defaultReasoning ?? AGY_DEFAULT_REASONING);
      }} icon={<EngineIcon engine="agy" />} testId="agy-model-picker" />
    {reasoning.length > 0 && <TraitSelect title="Thinking" selected={effort} value={reasoning.find((option) => option.id === effort)?.label ?? effort}
      items={reasoning.map((option) => ({ ...option, defaultValue: option.id === defaultEffort }))}
      onSelect={(value) => props.onReasoningEffortChange?.(value)} testId="agy-reasoning-picker" />}
  </div>;
}
