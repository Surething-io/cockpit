'use client';

import type { ReactNode } from 'react';

import { AgentModelTraitsPicker } from '../AgentModelTraitsPicker';
import { GrokModelTraitsPicker } from '../GrokModelTraitsPicker';
import { AgyModelTraitsPicker } from '../AgyModelTraitsPicker';
import { OllamaModelPicker } from '../OllamaModelPicker';
import { EngineConfigPicker } from '../EngineConfigPicker';
import { PiThinkingPicker } from '../PiThinkingPicker';
import type { OllamaRunContext, PiThinkingLevel, PiThinkingOptions } from '../../shared/piThinking';
import type { ChatEngine, ClaudeEffort, CodexReasoningEffort, EngineModelId } from '../types';
import type { MobileRunConfig } from './mobileRunConfig';
import { isApiKeyEngine } from '../apiKeyEngines';

/**
 * The mobile counterpart of Chat.tsx's engine options row: the same pickers, laid out
 * to WRAP rather than scroll, because a horizontal scroller here would fight the
 * page-swipe gesture MobileApp owns. Model/trait choices only — plan mode, the
 * independent-task toggle and the balance readout stay desktop-only.
 *
 * `config` must already hold the EFFECTIVE values (defaults applied), so what the pills
 * show is exactly what the next send uses.
 */
interface MobileEngineOptionsProps {
  engine: ChatEngine | undefined;
  config: MobileRunConfig;
  onChange: (patch: Partial<MobileRunConfig>) => void;
  onHasKeyChange: (hasKey: boolean) => void;
  piThinking: {
    options?: PiThinkingOptions;
    runContext?: OllamaRunContext;
    level?: PiThinkingLevel;
    onChange: (level: PiThinkingLevel) => void;
    retry: () => void;
  };
}

export function MobileEngineOptions({ engine, config, onChange, onHasKeyChange, piThinking }: MobileEngineOptionsProps) {
  const isClaude = !engine || engine === 'claude';
  const apiKeyEngine = isApiKeyEngine(engine) ? engine : null;

  let body: ReactNode = null;
  if (isClaude || engine === 'codex') {
    body = (
      <AgentModelTraitsPicker
        engine={isClaude ? 'claude' : 'codex'}
        claudeModel={config.claudeModel}
        onClaudeModelChange={(claudeModel) => onChange({ claudeModel })}
        claudeEffort={config.claudeEffort}
        onClaudeEffortChange={(claudeEffort: ClaudeEffort) => onChange({ claudeEffort })}
        claudeFastMode={config.claudeFastMode}
        onClaudeFastModeChange={(claudeFastMode) => onChange({ claudeFastMode })}
        claudeThinking={config.claudeThinking}
        onClaudeThinkingChange={(claudeThinking) => onChange({ claudeThinking })}
        codexModel={config.codexModel}
        onCodexModelChange={(codexModel) => onChange({ codexModel })}
        codexReasoningEffort={config.codexReasoningEffort}
        onCodexReasoningEffortChange={(codexReasoningEffort: CodexReasoningEffort) => onChange({ codexReasoningEffort })}
      />
    );
  } else if (engine === 'grok') {
    body = (
      <GrokModelTraitsPicker
        model={config.grokModel}
        onModelChange={(grokModel) => onChange({ grokModel })}
        reasoningEffort={config.grokReasoningEffort}
        onReasoningEffortChange={(grokReasoningEffort) => onChange({ grokReasoningEffort })}
      />
    );
  } else if (engine === 'agy') {
    body = (
      <AgyModelTraitsPicker
        model={config.agyModel}
        onModelChange={(agyModel) => onChange({ agyModel })}
        reasoningEffort={config.agyReasoningEffort}
        onReasoningEffortChange={(agyReasoningEffort) => onChange({ agyReasoningEffort })}
      />
    );
  } else if (engine === 'ollama') {
    body = (
      <>
        <OllamaModelPicker currentModel={config.ollamaModel} onModelChange={(ollamaModel) => onChange({ ollamaModel })}
          onConnectionChange={piThinking.retry} />
        <PiThinkingPicker {...piThinking} showContext />
      </>
    );
  } else if (apiKeyEngine) {
    body = (
      <>
        <EngineConfigPicker
          engine={apiKeyEngine}
          currentModel={config.engineModels?.[apiKeyEngine]}
          onModelChange={(model: EngineModelId) => onChange({ engineModels: { ...config.engineModels, [apiKeyEngine]: model } })}
          onHasKeyChange={onHasKeyChange}
        />
        <PiThinkingPicker {...piThinking} />
      </>
    );
  }

  if (!body) return null;
  return (
    <div className="flex flex-shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card/50 px-2 py-1 [&_[data-agent-model-traits]]:flex-wrap">
      {body}
    </div>
  );
}
