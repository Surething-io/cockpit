import { Effect } from 'effect';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';

export interface PromptSuggestionPush {
  sessionId: string;
  suggestion: string;
}

/**
 * Push a predicted next prompt to every window over the global-state socket.
 *
 * Used for suggestions produced after a run has ended (Codex, see
 * engines/codexSuggestion.ts): by then the run's own /ws/session-stream
 * subscription is closed, so the per-run event path cannot carry it. Same
 * transport and shape as broadcastSessionTitle.
 */
export const broadcastPromptSuggestion = (push: PromptSuggestionPush) =>
  Effect.sync(() => broadcastToGlobalState({ type: 'prompt-suggestion', data: push }));
