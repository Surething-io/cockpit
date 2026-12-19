import { isApiKeyEngine as isApiKeyEngineId } from '@cockpit/shared-utils/piEngines';
import { GROK_DEFAULT_MODEL, GROK_DEFAULT_REASONING } from '../shared/grokModels';
import { AGY_DEFAULT_MODEL } from '../shared/agyModels';
import { supportsIndependentTask } from '../shared/independentTask';
import type { UseChatStreamOptions } from './useChatStream';

/** The composer selections a turn is dispatched with. */
export type TurnInputs = Pick<UseChatStreamOptions,
  'engine' | 'noHistory' | 'ollamaModel' | 'engineModel' | 'piThinkingLevel' | 'claudeModel' | 'claudeEffort'
  | 'claudeFastMode' | 'claudeThinking' | 'codexModel' | 'codexReasoningEffort' | 'grokModel' | 'grokReasoningEffort'
  | 'agyModel' | 'agyReasoningEffort'> & { language: string };

/**
 * The per-turn dispatch fields every turn carries — the selected model, effort,
 * plan mode, independent-task flag. This is the ONLY place they are assembled:
 * a hand send, a queued send and a mid-run inject (which starts the next turn when
 * the run has already closed) all spread this, so none can drop a field the others
 * carry. Pinned by turnParams.test.ts.
 */
export function buildTurnParams(inputs: TurnInputs, usePlanMode: boolean | undefined): Record<string, unknown> {
  const {
    engine, noHistory, ollamaModel, engineModel, piThinkingLevel, claudeModel, claudeEffort, claudeFastMode,
    claudeThinking, codexModel, codexReasoningEffort, grokModel, grokReasoningEffort, agyModel, agyReasoningEffort,
  } = inputs;
  const isClaudeEngine = !engine || engine === 'claude';
  // API-key providers share the embedded Pi runtime.
  const isApiKeyEngine = isApiKeyEngineId(engine);
  const canDropHistory = supportsIndependentTask(engine);
  return {
    language: inputs.language,
    ...(engine === 'ollama' && ollamaModel && { model: ollamaModel }),
    ...(isApiKeyEngine && engineModel && { model: engineModel }),
    ...((isApiKeyEngine || engine === 'ollama') && piThinkingLevel !== undefined && { piThinkingLevel }),
    ...(isClaudeEngine && claudeModel && { model: claudeModel }),
    ...(isClaudeEngine && claudeEffort && { claudeEffort }),
    ...(isClaudeEngine && claudeFastMode !== undefined && { claudeFastMode }),
    ...(isClaudeEngine && claudeThinking !== undefined && { claudeThinking }),
    ...(engine === 'codex' && codexModel && { model: codexModel }),
    ...(engine === 'codex' && codexReasoningEffort && { codexReasoningEffort }),
    // Ask for a predicted next prompt; the server honours settings.json's toggle.
    ...(engine === 'codex' && { promptSuggestions: true }),
    ...(engine === 'grok' && { model: grokModel && grokModel !== 'grok-build' ? grokModel : GROK_DEFAULT_MODEL }),
    ...(engine === 'grok' && { grokReasoningEffort: grokReasoningEffort || GROK_DEFAULT_REASONING }),
    // Unset → the server reuses the session's last choice, else the account's default.
    ...(engine === 'agy' && agyModel && agyModel !== AGY_DEFAULT_MODEL && { model: agyModel }),
    ...(engine === 'agy' && agyReasoningEffort && { agyReasoningEffort }),
    // Plan mode: Claude's SDK plan mode, or Antigravity's `plan` mode.
    // When unchecked, omit → server defaults to bypassPermissions / agy's default mode.
    ...(usePlanMode && (isClaudeEngine || engine === 'agy') && { permissionMode: 'plan' }),
    // Independent task (shared/independentTask.ts). Omitted when off.
    ...(canDropHistory && noHistory && { noHistory: true }),
  };
}
