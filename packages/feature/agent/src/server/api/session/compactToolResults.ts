/**
 * Trim tool-call results out of a history page; the full text is fetched on
 * demand (`resultOf` on /api/session-by-path).
 *
 * Why: tool results are the bulk of a history page and the list view never
 * shows them — measured on real sessions, string results were about half of a
 * page's gzip bytes, and a single screenshot read as an inline base64 image was
 * 318KB of a 375KB page. Over a phone link that is the wait between opening a
 * session and seeing it. Only the expanded tool row and the details modal read
 * the full text, and both ask for it (useFullToolResult).
 *
 * The cut keeps what code reads, not just what eyes read:
 *  - A long TEXT result keeps both ends. Parsers anchor there — Claude's
 *    `^Exit code N` at the start, Pi's `exited with code N$` at the end — so
 *    they read a preview exactly as they read the original.
 *  - A text result that IS a JSON document is never cut: its consumers parse it
 *    whole (AskUserQuestion answers), and half a document parses as nothing.
 *  - A STRUCTURED result (Claude's content-block array) keeps its shape; only
 *    its oversized strings (base64 image data) are emptied.
 * Either way `resultLength` records the original size, which is also how the
 * client tells a preview from a complete result, and the facts code derives
 * from the text (exit code, workflow run id — shared/resultFacts.ts) are taken
 * from the FULL text first and shipped as fields, so no marker can be lost to
 * the cut wherever it sat.
 *
 * Never mutates: the messages come from a parse shared by every reader
 * (parsedHistoryCache).
 */
import type { ChatMessage } from './transcriptParsers';
import { extractResultFacts } from '../../../shared/resultFacts';

export const RESULT_PREVIEW = { max: 2048, head: 1024, tail: 512 } as const;

type ToolCall = NonNullable<ChatMessage['toolCalls']>[number] & {
  resultLength?: number;
  exitCode?: number;
  workflowRunId?: string;
};

/** A cut call: its preview, original size, and the facts read off the full text. */
function trimmed(call: ToolCall, result: unknown, resultLength: number): ToolCall {
  const facts = extractResultFacts(call);
  return {
    ...call,
    result: result as string,
    resultLength,
    // A structured exit code from the engine stays authoritative.
    ...(facts.exitCode !== undefined && typeof call.exitCode !== 'number' ? { exitCode: facts.exitCode } : {}),
    ...(facts.workflowRunId !== undefined ? { workflowRunId: facts.workflowRunId } : {}),
  };
}

function isJsonDocument(text: string): boolean {
  const first = text.trimStart()[0];
  if (first !== '{' && first !== '[') return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

function emptyLargeStrings(value: unknown): unknown {
  if (typeof value === 'string') return value.length > RESULT_PREVIEW.max ? '' : value;
  if (Array.isArray(value)) return value.map(emptyLargeStrings);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptyLargeStrings(v)]));
  }
  return value;
}

function compactCall(call: ToolCall): ToolCall {
  const result: unknown = call.result;
  if (typeof result === 'string') {
    if (result.length <= RESULT_PREVIEW.max || isJsonDocument(result)) return call;
    const { head, tail } = RESULT_PREVIEW;
    const elided = result.length - head - tail;
    const preview = `${result.slice(0, head)}\n\n… ${elided} characters elided …\n\n${result.slice(-tail)}`;
    return trimmed(call, preview, result.length);
  }
  if (result && typeof result === 'object') {
    const serialized = JSON.stringify(result);
    if (serialized.length <= RESULT_PREVIEW.max) return call;
    return trimmed(call, emptyLargeStrings(result), serialized.length);
  }
  return call;
}

export function compactToolResults(messages: ChatMessage[]): ChatMessage[] {
  let changed = false;
  const out = messages.map((message) => {
    if (!message.toolCalls?.length) return message;
    const toolCalls = message.toolCalls.map(compactCall);
    if (toolCalls.every((call, i) => call === message.toolCalls![i])) return message;
    changed = true;
    return { ...message, toolCalls };
  });
  return changed ? out : messages;
}
