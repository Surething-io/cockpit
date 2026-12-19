import { isPiEngine } from '@cockpit/shared-utils/piEngines';

/**
 * Engines that can run an "independent task" (the noHistory toggle): a turn the model runs
 * without the session's earlier turns. The one list — the composer toggle, the dispatched
 * params and scheduled tasks all ask here, so an engine cannot be offered the toggle and
 * then have one entry point drop it.
 *  - Pi engines (ollama + API-key providers) filter prior context in their own loop.
 *  - Claude and Codex stash their vendor transcript / rollout for the turn.
 *  - Grok and Antigravity run the turn in a fresh native conversation and merge it back.
 * An unset engine is Claude.
 */
export function supportsIndependentTask(engine: string | undefined | null): boolean {
  return !engine || engine === 'claude' || engine === 'codex' || engine === 'grok' || engine === 'agy' || isPiEngine(engine);
}
