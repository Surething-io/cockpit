/**
 * In-context compaction for Pi sessions on Ollama.
 *
 * Pi's built-in compaction serializes the conversation into one text block for a
 * fresh summarization request: thinking is dropped and every tool result is cut to
 * 2000 characters. That assumes a hosted provider whose reasoning is not replayable.
 * Local reasoning models are the opposite case: Pi replays their full reasoning on
 * every request, and models like Qwen write nearly all of their conclusions there.
 * A summary built without it keeps "which files were read" and loses "what was
 * found", so the model re-reads the same files after every compaction.
 *
 * This summarizes in context instead: the exact request the session would send next,
 * plus one user message asking for the summary. The model sees everything it
 * saw, and the unchanged prefix lets Ollama reuse its prompt cache. Pi reserves
 * `reserveTokens` below the window precisely for this request; when the summary
 * does not fit, or on overflow recovery, this declines and Pi falls back to its own
 * compaction. A thrown error has the same effect (the extension runner catches it).
 */
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import type { AgentSession, CompactionResult, FileOperations, SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';

/** Room reserved for the appended summary request itself. */
const SUMMARY_PROMPT_TOKENS = 1024;
/** Below this the summary would be too short to carry the work forward; fall back instead. */
const MIN_SUMMARY_TOKENS = 4096;
const MAX_SUMMARY_TOKENS = 16384;

/** The summary should leave headroom inside its token budget: roughly 2 tokens per word. */
const WORDS_PER_TOKEN = 0.5;

/**
 * The summary request appended after the live context.
 *
 * Task-agnostic by design. The sections are the ones a coding agent needs to resume:
 * request and intent, every user message, errors and fixes, files, pending work,
 * current work, next step. Three additions held up in a
 * comparison on real sessions against Pi's own template and two earlier drafts:
 * carrying an earlier summary's items forward, marking how each item is known, and
 * a word limit taken from the output budget (a summary that runs past it is cut off
 * and wasted). An `<analysis>` pre-pass is left out: with a few thousand tokens of
 * budget it crowds out the summary itself.
 */
export function summaryPrompt(maxTokens: number): string {
  const words = Math.round(maxTokens * WORDS_PER_TOKEN);
  return `Context limit reached. Everything above will be replaced by your summary, and another instance of you will continue the task from it alone; the most recent messages are kept verbatim after it.

Do NOT call any tools. Reply with the summary text only, at most ${words} words, using these sections:

1. Request and intent — everything the user has asked for, and why, in detail.
2. User messages — every message the user wrote (not tool output), in order. Quote short ones in full; condense long ones without dropping any instruction, constraint or preference. Keep every correction the user made.
3. Established so far — what has been learned, checked or decided, one line each: <subject> — <result> — <how it is known: ran | read | inferred>. Include things checked and found fine, and conclusions that so far exist only in your reasoning. If an earlier summary appears above, carry its items over first.
4. Errors and fixes — what went wrong, how it was resolved, and any feedback the user gave about it.
5. Files and artifacts — the files, commands, URLs or other material the remaining work depends on, and why; quote only the exact lines the next steps need.
6. Pending tasks — what has been asked for and is not done yet.
7. Current work — precisely what was in progress immediately before this summary.
8. Next step — the immediate next action, only if it follows directly from the user's latest request; quote the latest messages that show where the work stopped.`;
}

/**
 * Room Pi keeps free below the window before it compacts (its default is 16384).
 *
 * The in-context summary has to fit in that room next to the live context, and the
 * room shrinks twice before the request is sent: the turn that crosses the threshold
 * lands on top of it (about 7K tokens in real Ollama sessions), and pi-ai then holds
 * back 4096 more against its own character-based estimate. At 16384 a large window
 * crossed the threshold with too little left, and the summary fell back to Pi's. A
 * sixth of the window, between Pi's default and 32768, leaves a full summary budget on
 * large windows and keeps small ones at the default instead of compacting every turn.
 */
export function compactionReserveTokens(contextWindow: number): number {
  return Math.min(32768, Math.max(16384, Math.round(contextWindow / 6)));
}

/** Output budget for the summary, or undefined when it cannot fit beside the current context. */
export function summaryOutputBudget(contextWindow: number, contextTokens: number): number | undefined {
  const room = contextWindow - contextTokens - SUMMARY_PROMPT_TOKENS;
  return room < MIN_SUMMARY_TOKENS ? undefined : Math.min(MAX_SUMMARY_TOKENS, room);
}

/** Same file lists and tags as Pi's compaction, so the next compaction can carry them forward. */
export function fileLists(fileOps: FileOperations): { readFiles: string[]; modifiedFiles: string[]; text: string } {
  const modified = new Set([...fileOps.written, ...fileOps.edited]);
  const readFiles = [...fileOps.read].filter((file) => !modified.has(file)).sort();
  const modifiedFiles = [...modified].sort();
  const sections = [
    ...(readFiles.length ? [`<read-files>\n${readFiles.join('\n')}\n</read-files>`] : []),
    ...(modifiedFiles.length ? [`<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`] : []),
  ];
  return { readFiles, modifiedFiles, text: sections.length ? `\n\n${sections.join('\n\n')}` : '' };
}

/**
 * The summary text of a reply; throws so Pi falls back when there is none.
 *
 * A tool call after the summary is ignored, not fatal: with the session's tools still
 * declared (they are part of the cached prefix), a model may write the full summary and
 * then reach for its next step anyway, as Qwen does. Only the text is the summary.
 */
export function summaryText(response: AssistantMessage): string {
  if (response.stopReason !== 'stop' && response.stopReason !== 'toolUse') {
    throw new Error(`In-context summary did not complete (stopReason=${response.stopReason})`);
  }
  const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('').trim();
  if (!text) throw new Error('In-context summary had no text');
  return text;
}

/**
 * Summarize `session` in place of Pi's compaction. Undefined = let Pi compact.
 *
 * The request is rebuilt along the same path as a normal turn (agent-loop
 * `streamAssistantResponse`): the session projection, the agent's context transform
 * and LLM conversion, its stream function and payload hook. Thinking is off so the
 * reasoning does not consume the reserved output budget.
 */
export async function summarizeInContext(session: AgentSession, event: SessionBeforeCompactEvent): Promise<CompactionResult | undefined> {
  if (event.reason === 'overflow') return undefined;
  const { preparation, signal } = event;
  const agent = session.agent;
  const model = agent.state.model;
  const maxTokens = summaryOutputBudget(model.contextWindow, preparation.tokensBefore);
  if (maxTokens === undefined) return undefined;

  const { normalizeContext } = await import('@earendil-works/pi-ai');
  const { clampMaxTokensToContext } = await import('@earendil-works/pi-ai/api/simple-options');
  let messages = session.sessionManager.buildSessionProjection().messages;
  if (agent.transformContext) messages = await agent.transformContext(messages, signal);
  const live = await agent.convertToLlm(messages);
  const timestamp = Date.now();
  const contextFor = (tokens: number) => normalizeContext({
    messages: [...live, { role: 'user', content: [{ type: 'text', text: summaryPrompt(tokens) }], timestamp } satisfies Message],
  });
  // pi-ai lowers max_tokens again from its own (character-based) estimate of the context.
  // Size the word limit from the budget the request will really get, not from ours.
  let context = contextFor(maxTokens);
  const outputTokens = clampMaxTokensToContext(model, context, maxTokens);
  if (outputTokens < MIN_SUMMARY_TOKENS) return undefined;
  if (outputTokens < maxTokens) context = contextFor(outputTokens);
  const apiKey = agent.getApiKey ? await agent.getApiKey(model.provider) : undefined;
  const stream = await agent.streamFunction(model, context, {
    ...(apiKey ? { apiKey } : {}), signal, maxTokens: outputTokens, onPayload: agent.onPayload, identity: agent.identity,
    // Thinking off, stated rather than implied: pi-ai types "off" as an absent level and then
    // sends the model's own off value (Ollama Qwen: reasoning_effort "none"). Pinned by test.
    reasoning: undefined,
  });
  const response = await stream.result();
  const files = fileLists(preparation.fileOps);
  return {
    summary: summaryText(response) + files.text,
    firstKeptEntryId: preparation.firstKeptEntryId,
    tokensBefore: preparation.tokensBefore,
    usage: response.usage,
    details: { readFiles: files.readFiles, modifiedFiles: files.modifiedFiles },
  };
}
