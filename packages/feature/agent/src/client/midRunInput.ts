/**
 * Engines whose live run takes further messages: the dispatcher injects them
 * into the running session (the claude CLI folds one in at the turn's next tool
 * boundary; Codex / Grok / the Pi providers queue it onto the run) instead of
 * starting a second, competing run.
 *
 * Shared by every composer that decides "send while running?" — the desktop
 * Chat and the /m MobileChat — so the two never disagree on which engines can.
 * Injection addresses the run by session id, so callers still need one.
 */
export function engineAcceptsMidRunInput(engine: string | undefined): boolean {
  return !engine
    || engine === 'claude'
    || engine === 'codex'
    || engine === 'grok'
    || engine === 'ollama'
    || engine === 'deepseek'
    || engine === 'kimi'
    || engine === 'glm'
    || engine === 'ark';
}
