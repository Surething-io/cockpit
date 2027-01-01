import { browserUuid } from '@cockpit/shared-utils/browserUuid';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL } from './AgentModelTraitsPicker';
import type { ChatEngine, ClaudeModelId, CodexModelId } from './types';
import { isApiKeyEngine, type EngineModels } from './apiKeyEngines';
import type { NativeModelEngine } from '../shared/nativeModelDefaults';

export interface DraftNativeModel {
  engine: NativeModelEngine;
  model: string;
}

/** The per-tab settings a scheduled task inherits — a subset of the tab record. */
export interface ScheduleSource {
  cwd: string;
  tabId: string;
  sessionId?: string;
  engine?: ChatEngine;
  ollamaModel?: string;
  engineModels?: EngineModels;
  claudeModel?: ClaudeModelId;
  codexModel?: CodexModelId;
  grokModel?: string;
  agyModel?: string;
}

/**
 * Which session, engine and model a scheduled task created from a tab runs on.
 * A new Claude or Codex chat gets its model from the composer, which may still
 * be loading it. Don't schedule on a hard-coded fallback in the meantime.
 */
export function scheduleTarget(s: ScheduleSource, draftModel?: DraftNativeModel) {
  const engine = s.engine;
  const nativeEngine = engine === 'codex' ? 'codex' : !engine || engine === 'claude' ? 'claude' : undefined;
  const selected = nativeEngine === 'codex' ? s.codexModel : s.claudeModel;
  const resolved = draftModel?.engine === nativeEngine ? draftModel?.model : undefined;
  const newNativeModel = !s.sessionId && nativeEngine ? selected ?? resolved : undefined;
  if (!s.sessionId && nativeEngine && !newNativeModel) return null;

  const model = newNativeModel ?? (
    engine === 'grok' ? s.grokModel
    : engine === 'agy' ? s.agyModel
    : engine === 'ollama' ? s.ollamaModel
    : isApiKeyEngine(engine) ? s.engineModels?.[engine]
    : engine === 'codex' ? (s.codexModel ?? DEFAULT_CODEX_MODEL)
    : (s.claudeModel ?? DEFAULT_CLAUDE_MODEL));
  return {
    cwd: s.cwd,
    tabId: s.tabId,
    // A brand-new chat has no session yet. Rather than block scheduling, hand the
    // task a random id: it misses every engine's session-file lookup, so the first
    // fire takes the existing startFresh path (see scheduledTasks.ts) and rebinds
    // the task to the session the engine mints. Must NOT be '': an empty id is not a
    // session key in any store, and lookups that build paths from it (a glob in the
    // old codex resolver) can land on an unrelated file.
    sessionId: s.sessionId ?? browserUuid(),
    engine,
    ...(model && { model }),
  };
}
