/**
 * In-context compaction for every Pi session.
 *
 * Pi's built-in compaction serializes the conversation into one text block for a
 * fresh summarization request: thinking is dropped and every tool result is cut to
 * 2000 characters. That assumes a provider whose reasoning is not replayable. Pi
 * replays the reasoning of the chat-completions models Cockpit runs through it
 * (Ollama, DeepSeek, Kimi, GLM), and models like Qwen write nearly all of their
 * conclusions there.
 * A summary built without it keeps "which files were read" and loses "what was
 * found", so the model re-reads the same files after every compaction.
 *
 * This summarizes in context instead: the exact request the session would send next,
 * plus one user message asking for the summary. The model sees everything it
 * saw, and the unchanged prefix lets the provider reuse its prompt cache. Pi reserves
 * `reserveTokens` below the window precisely for this request; when the summary
 * does not fit, or on overflow recovery, this declines and Pi falls back to its own
 * compaction. A thrown error has the same effect (the extension runner catches it).
 */
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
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

/** How many recently read files are restored after a compaction, and how much of each. */
export const RESTORE_MAX_FILES = 5;
export const RESTORE_MAX_FILE_CHARS = 20000;
/** Restored files take at most this share of the window (about 3.5 characters per token). */
const RESTORE_WINDOW_SHARE = 0.1;

type ToolCallLike = { type: string; name?: string; arguments?: unknown };
type MessageLike = { role: string; content?: unknown; timestamp?: number };

/** File paths a tool call worked with: read's `path`, and path-like words in a bash or PowerShell command. */
export function toolCallPaths(call: ToolCallLike): string[] {
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  if (call.name === 'read' && typeof args.path === 'string') return [args.path];
  if (call.name === 'bash' && typeof args.command === 'string') {
    return args.command.match(/(?:~|\.{1,2})?\/?[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]+\b/g) ?? [];
  }
  if (call.name === 'powershell' && typeof args.command === 'string') {
    return args.command.replaceAll('\\', '/').match(/(?:[A-Za-z]:|~|\.{1,2})?\/?[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]+\b/g) ?? [];
  }
  return [];
}

/** Paths in the order they were last touched, oldest first. */
function pathsByRecency(messages: readonly MessageLike[]): string[] {
  const order: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content as ToolCallLike[]) {
      if (block.type !== 'toolCall') continue;
      for (const path of toolCallPaths(block)) {
        const at = order.indexOf(path);
        if (at >= 0) order.splice(at, 1);
        order.push(path);
      }
    }
  }
  return order;
}

/**
 * The files worth restoring after a compaction: the most recently worked-with ones
 * from the part being summarized that still exist, skipping any the kept messages
 * already show (they stay in context verbatim). Most recent first.
 */
export async function recentFilesToRestore(summarized: readonly MessageLike[], kept: readonly MessageLike[], cwd: string): Promise<string[]> {
  const keptPaths = new Set(pathsByRecency(kept).map((path) => (isAbsolute(path) ? path : join(cwd, path))));
  const picked: string[] = [];
  for (const path of pathsByRecency(summarized).reverse()) {
    const absolute = isAbsolute(path) ? path : join(cwd, path);
    if (keptPaths.has(absolute) || picked.includes(absolute)) continue;
    const info = await stat(absolute).catch(() => undefined);
    if (!info?.isFile()) continue;
    picked.push(absolute);
    if (picked.length === RESTORE_MAX_FILES) break;
  }
  return picked;
}

/** The restored files as a summary section, within `budgetChars` overall. Empty when nothing fits. */
export async function restoredFilesSection(paths: readonly string[], budgetChars: number): Promise<string> {
  const parts: string[] = [];
  let used = 0;
  for (const path of paths) {
    const text = await readFile(path, 'utf8').catch(() => undefined);
    if (text === undefined || text.includes('\u0000')) continue;
    const body = text.length > RESTORE_MAX_FILE_CHARS
      ? `${text.slice(0, RESTORE_MAX_FILE_CHARS)}\n[... ${text.length - RESTORE_MAX_FILE_CHARS} more characters; read the file for the rest]`
      : text;
    const part = `### ${path}\n\`\`\`\`\n${body}\n\`\`\`\``;
    if (used + part.length > budgetChars) continue;
    parts.push(part);
    used += part.length;
  }
  if (!parts.length) return '';
  return `\n\n## Files as they are now\nThe files most recently worked with, re-read at this compaction. Their content below is current; there is no need to read them again unless they change.\n\n${parts.join('\n\n')}`;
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
  // Restore what the model was working with, as the files read before a summary are
  // otherwise read again right after it (13 files in one review, within minutes).
  const summarized = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages] as MessageLike[];
  const cutoff = Math.max(0, ...summarized.map((m) => m.timestamp ?? 0));
  const kept = (messages as MessageLike[]).filter((m) => (m.timestamp ?? 0) > cutoff);
  const cwd = session.sessionManager.getCwd();
  const restored = await restoredFilesSection(await recentFilesToRestore(summarized, kept, cwd),
    Math.floor(model.contextWindow * RESTORE_WINDOW_SHARE * 3.5));
  return {
    summary: summaryText(response) + restored + files.text,
    firstKeptEntryId: preparation.firstKeptEntryId,
    tokensBefore: preparation.tokensBefore,
    usage: response.usage,
    details: { readFiles: files.readFiles, modifiedFiles: files.modifiedFiles },
  };
}
