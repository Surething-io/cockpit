'use client';

import { TraitSelect } from './AgentModelTraitsPicker';
import { formatContextWindow } from '../shared/piThinking';
import type { OllamaRunContext, PiThinkingLevel, PiThinkingOptions } from '../shared/piThinking';

export function PiThinkingPicker({ options, level, onChange, runContext, showContext = false }: {
  options?: PiThinkingOptions;
  level?: PiThinkingLevel;
  onChange: (level: PiThinkingLevel) => void;
  runContext?: OllamaRunContext;
  showContext?: boolean;
}) {
  const thinkingTitle = options?.mode === 'required' ? 'Thinking (required)' : 'Thinking';
  const label = (id: PiThinkingLevel) => {
    const value = options?.labels[id] ?? id;
    return value.charAt(0).toUpperCase() + value.slice(1);
  };
  const context = runContext ?? options;
  const tokens = context?.contextWindow;
  const configured = context?.contextSource === 'configured';
  const caption = runContext ? 'Last run: ' : configured ? 'Configured: ' : '';
  const contextTitle = runContext
    ? `Last run’s Pi context budget${configured ? ' (configured fallback)' : ''}`
    : configured ? 'Configured context budget' : 'Ollama context window';
  return <>
    {options && level && options.mode !== 'none' && (options.levels.length <= 1
      ? <span className="text-xs text-muted-foreground whitespace-nowrap" title={thinkingTitle} data-testid="pi-thinking-required">{label(level)}</span>
      : <TraitSelect title={thinkingTitle} selected={level}
          value={label(level)} items={options.levels.map((id) => ({ id, label: label(id), defaultValue: id === options.defaultLevel }))}
          onSelect={onChange} testId="pi-thinking-picker" />)}
    {showContext && context && (
      <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums" data-testid="pi-context-window"
        title={tokens === undefined ? 'Ollama determines context on send' : `${contextTitle}: ${tokens.toLocaleString('en-US')} tokens`}>
        {tokens === undefined ? 'Context on send' : `${caption}${formatContextWindow(tokens)}`}
      </span>
    )}
  </>;
}
