// Transcript -> ChatMessage parsers for every engine session jsonl, plus the
// turn split that `beforeTurnIndex` pagination is expressed in.
//
// Deliberately NOT in session-by-path.ts: that module is re-exported wholesale
// by its Next route shim (`export *` in src/app/api/session-by-path/route.ts),
// and Next rejects any export from a route file that is not a route field, so
// a second caller cannot import from there. See the same note in
// session/transcriptToMessages.ts.
//
// Every caller that needs to talk about "the Nth turn" or "the user messages of
// this session" MUST come through here. Re-deriving either is the trap recorded
// in convertToChatMessages: not every `type:"user"` line is a human message
// (skill bodies, task notifications, tool_result tails), and fork.ts once cut a
// 21-turn conversation into 58 by guessing.
import * as fs from 'fs';
import { createHash, type Hash } from 'node:crypto';
import { Effect } from 'effect';
import { historyReferences } from '../../historyWindow';
import { isPiSessionPath } from '@cockpit/shared-utils';
import { readPiSession, piSelection } from '../../../effect/piSessionLive';
import type { TranscriptSource } from '../../transcriptSource';
export type { TranscriptSource } from '../../transcriptSource';
import { injectionKind, isHumanTurnStart, queuedPromptAsUserEntry } from '../../../shared/transcriptTurns';
import { asyncLaunchTaskId, parseTaskNotification, type ToolCallTask } from '../../../shared/subagentTask';
import { generateCodexTitle, generateTitle } from '../../sessionTitle';
import { codexPromptText, projectCodexUserMessage, type CodexUserMessage, type CodexSubagentNotice } from '../../../shared/codexPrompt';
import { splitTurns } from '../../../shared/chatTurns';
export { splitTurns } from '../../../shared/chatTurns';
import { detectBotName } from '../../../shared/botSession';
import { appendTextPart, appendToolPart, joinAssistantText } from '../../../shared/assistantText';
import type { MessagePart } from '../../../shared/assistantText';
import {
  CODEX_AGENT_MESSAGE_TYPE,
  CODEX_CUSTOM_TOOL_NAMES,
  CODEX_EXEC_SCRIPT_FN_NAME,
  CODEX_SPAWN_FN_NAME,
  CODEX_WAIT_FN_NAME,
  codexAgentResultText,
  codexItemBubble,
  type CodexItemLike,
  codexExecScriptCall,
  codexSpawnDescription,
  codexToolOutputText,
  codexWebSearchCall,
  extractCodexUserContent,
  normalizeCodexToolInput,
  normalizeCodexToolName,
  codexUnknownCallResult,
  parseCodexAgentMessage,
  parseCodexExecScript,
  parseCodexSpawnOutput,
  parseCodexSubAgentActivity,
  parseCodexTokenUsage,
  parseCodexUnknownCall,
  parseCodexWaitOutput,
} from './codexTools';

export interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface TranscriptMessage {
  type: string;
  // Harness-injected (non-typed) user messages are marked so they can be routed
  // out of the "user bubble" bucket: `isMeta` (skill body / image annotation /
  // compact summary), `origin.kind` (e.g. 'task-notification'), and
  // `sourceToolUseID` (the tool call a skill body was loaded by).
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  sourceToolUseID?: string;
  message?: {
    role?: string;
    /** Structured provider failure preserved by native transcript adapters. */
    errorMessage?: string;
    content?: string | Array<{
      type: string;
      text?: string;
      name?: string;
      id?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      content?: string;
      is_error?: boolean;
      source?: {
        type: string;
        media_type: string;
        data: string;
      };
    }>;
    usage?: TokenUsage;
  };
  uuid?: string;
  /** Original input identity when the journal wraps it in a queued attachment. */
  sourceId?: string;
  sessionId?: string;
  timestamp?: string;
  toolUseResult?: {
    stdout?: string;
    stderr?: string;
    // Async Agent/Task launch receipt: {isAsync, status:'async_launched', agentId}.
    // Read through asyncLaunchTaskId — never by pattern-matching the receipt prose.
    isAsync?: boolean;
    status?: string;
    agentId?: string;
  };
}

export interface MessageImage {
  type: 'base64';
  media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
  /** On a history page or a live run only: where to load the image from. `data` is then empty and
   *  `dataLength` is the length it had (server compactImages). */
  url?: string;
  dataLength?: number;
}

/** One entry of ChatMessage.toolCalls, named so the codex parser can hold references. */
export type CodexToolCall = NonNullable<ChatMessage['toolCalls']>[number];

export interface ChatMessage {
  /** Reference for reading this persisted text bubble with the CLI. */
  messageRef?: string;
  sourceId?: string;
  /** Source records through this input, before later records enrich rendered rows. */
  sourcePrefix?: string;
  sourceTaskId?: string;
  sourceRef?: import("../../../shared/historyReference").HistoryReference;
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** Raw terminal error, kept separate from answer text for live/history reconciliation. */
  streamError?: string;
  images?: MessageImage[];
  timestamp?: string;
  /** A Codex notice preceding the user block in the same raw message belongs to that user's turn. */
  turnUserId?: string;
  /** Codex tasks are atomic pagination, fork and deletion units. */
  turnId?: string;
  turnUserCount?: number;
  turnStartedAt?: string;
  // Set on role:'system' rows — a harness event rendered as a muted one-line bar
  // (not a conversation bubble). `task-notification` shows the <summary> line.
  systemEvent?: { kind: 'task-notification' | 'meta'; status?: string; detail?: string };
  // Ordered text/tool skeleton of the turn — see shared/assistantText.ts. Built
  // in lockstep with `content`, which stays derivable from it (deriveContent).
  parts?: MessagePart[];
  toolCalls?: Array<{
    id: string;
    /** Timestamp of the individual tool record, even within a merged assistant turn. */
    timestamp?: string;
    isError?: boolean;
    exitCode?: number;
    name: string;
    input: Record<string, unknown>;
    result?: string;
    isLoading: boolean;
    // Skill body loaded by this call (folded here instead of shown as a user bubble).
    skillContent?: string;
    // The background task this call spawned — see shared/subagentTask.ts.
    task?: ToolCallTask;
  }>;
}
/**
 * A transcript to parse: a path on disk, or its full text already in memory.
 *
 * The in-memory form exists for "independent task" turns, where the file on disk holds
 * only the in-flight turn and the conversation has to be reassembled from the stash
 * before anyone reads it (see effect/logicalTranscript.ts).
 */
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
/** Long enough to hold every IGNORED_RECORD_PREFIXES entry plus the byte after it. */
const HEAD_BYTES = 32;

/**
 * The transcript's lines, split on `\n` only (a trailing `\r` is dropped).
 *
 * Not readline: it also breaks lines at U+2028 / U+2029, which JSON.stringify
 * emits unescaped inside strings, so such a record arrived as two unparseable
 * halves and was silently lost. It also decoded every byte before anyone looked
 * at a line, and its splitting regex was a tenth of a long session's parse.
 *
 * `skip` sees the first HEAD_BYTES of a line (ASCII-safe: it only matches
 * ASCII prefixes) and lets a caller drop a line before it is decoded at all.
 */
async function* transcriptLines(source: TranscriptSource, skip?: (head: string) => boolean): AsyncGenerator<string> {
  if (typeof source === 'string') {
    for await (const { line } of transcriptLinesFrom(source, 0, skip)) if (line !== null) yield line;
    return;
  }
  {
    const { text } = source;
    let start = 0;
    while (start < text.length) {
      let end = text.indexOf('\n', start);
      if (end === -1) end = text.length;
      const line = text.charCodeAt(end - 1) === CARRIAGE_RETURN ? text.slice(start, end - 1) : text.slice(start, end);
      start = end + 1;
      if (!skip?.(line.slice(0, HEAD_BYTES))) yield line;
    }
    return;
  }
}

/**
 * The lines of a transcript FILE from byte `start` on — the one splitter both
 * the whole-file parse and the incremental reader (incrementalTranscript.ts)
 * use, so they cannot disagree about where a line ends.
 *
 * Each complete line comes with `end`, the byte offset just past its `\n`; the
 * unterminated last line, if any, comes last with `end: null` (it may still be
 * being written). A line `skip` drops is reported with `line: null`, so a
 * caller can still count and advance past it.
 */
export async function* transcriptLinesFrom(
  path: string, start: number, skip?: (head: string) => boolean,
): AsyncGenerator<{ line: string | null; end: number | null }> {
  const emit = (buffer: Buffer, from: number, to: number): string | null => {
    if (to > from && buffer[to - 1] === CARRIAGE_RETURN) to--;
    if (skip?.(buffer.toString('latin1', from, Math.min(to, from + HEAD_BYTES)))) return null;
    return buffer.toString('utf8', from, to);
  };
  let rest: Buffer | null = null;
  // File offset of buffer[0].
  let base = start;
  for await (const chunk of fs.createReadStream(path, { start, highWaterMark: 1024 * 1024 })) {
    const buffer: Buffer = rest ? Buffer.concat([rest, chunk as Buffer]) : chunk as Buffer;
    let from = 0;
    for (let end = buffer.indexOf(NEWLINE, from); end !== -1; end = buffer.indexOf(NEWLINE, from)) {
      const line = emit(buffer, from, end);
      from = end + 1;
      yield { line, end: base + from };
    }
    rest = from < buffer.length ? buffer.subarray(from) : null;
    base += from;
  }
  if (rest) yield { line: emit(rest, 0, rest.length), end: null };
}

/**
 * Which slice of turns to return. `beforeTurnIndex` + `limit` walks BACKWARDS
 * (scroll-up paging); `fromTurnIndex` pins the start instead, for "bring turn N
 * back on screen" jumps.
 *
 * The two anchors differ in what they survive: a `limit` computed by the client
 * from a totalTurns it read earlier silently slides forward if the session grew
 * in between, so the very turn being jumped to falls out of the window.
 * `fromTurnIndex` is resolved against the totalTurns of THIS read, so it cannot.
 */
export interface TurnPage {
  limit?: number;
  beforeTurnIndex?: number;
  fromTurnIndex?: number;
}

/**
 * Record types Claude Code writes that no view here reads: raw API request
 * payloads and cost bookkeeping. They are a third of a long session's bytes
 * (25 MB of an 86 MB transcript), so they are dropped on a prefix test before
 * paying for JSON.parse. These records are written with `type` as their first
 * key; a line that merely mentions one of these names elsewhere is parsed as
 * usual. Deliberately a deny list: other engines' records share this parser.
 */
const IGNORED_RECORD_PREFIXES = [
  '{"type":"api-request"',
  '{"type":"api-request-blob"',
  '{"type":"api-request-shape"',
  '{"type":"cost-state"',
];

export function isIgnoredRecordLine(line: string): boolean {
  if (!line.startsWith('{"type":"')) return false;
  return IGNORED_RECORD_PREFIXES.some((prefix) => line.startsWith(prefix) && (line[prefix.length] === ',' || line[prefix.length] === '}'));
}

export async function parseTranscriptFile(
  filePath: TranscriptSource,
  page: TurnPage = {}
): Promise<{
  messages: ChatMessage[];
  title: string;
  model?: string;
  /** Name of the Bot this session was dispatched for, if any (shared/botSession.ts). */
  bot?: string;
  usage?: TokenUsage;
  totalTurns: number;
  hasMore: boolean;
  /** Index of the first returned turn — the cursor a further scroll-up pages before. */
  startTurnIndex: number;
}> {
  if (typeof filePath === 'string' && isPiSessionPath(filePath)) {
    const native = await Effect.runPromise(readPiSession(filePath));
    const raw = native.messages as TranscriptMessage[];
    const messages = convertToChatMessages(raw);
    const prompts = messages.filter((m) => m.role === 'user').map((m) => m.content);
    const last = native.entries.findLast((e) => e.type === 'message' && e.message.role === 'assistant');
    const usage = last?.type === 'message' && last.message.role === 'assistant' ? {
      input_tokens: last.message.usage.input, output_tokens: last.message.usage.output,
      cache_read_input_tokens: last.message.usage.cacheRead, cache_creation_input_tokens: last.message.usage.cacheWrite,
    } : undefined;
    return { ...pageTurns(messages, page), title: generateTitle(native.name ?? '', '', prompts), bot: detectBotName(prompts[0]), usage, model: piSelection(native.entries).model };
  }
  const fold = createClaudeFold();
  for await (const line of transcriptLines(filePath, isIgnoredRecordLine)) foldClaudeLine(fold, line);
  return finishClaudeFold(fold, page);
}

/**
 * The state a Claude-format parse accumulates line by line. Everything here is
 * append-only, which is what lets incrementalTranscript.ts resume it from where
 * the last read stopped instead of re-reading the file.
 *
 * `prefixes[i]` is the source-prefix hash of raw record i (the running sha256
 * over every record's line up to and including it) — what convertToChatMessages
 * used to compute by re-hashing every line on every parse. Taken here, the line
 * itself need not be kept.
 */
export interface ClaudeFold {
  raw: TranscriptMessage[];
  prefixes: (string | undefined)[];
  hash: Hash;
  aiTitle: string;
  summary: string;
  userTextMessages: string[];
  lastUsage?: TokenUsage;
}

export function createClaudeFold(): ClaudeFold {
  return { raw: [], prefixes: [], hash: createHash('sha256'), aiTitle: '', summary: '', userTextMessages: [] };
}

/** An independent copy, for parsing a line that may not be final yet. */
export function forkClaudeFold(fold: ClaudeFold): ClaudeFold {
  return { ...fold, raw: fold.raw.slice(), prefixes: fold.prefixes.slice(), hash: fold.hash.copy(), userTextMessages: fold.userTextMessages.slice() };
}

export function foldClaudeLine(fold: ClaudeFold, line: string): void {
  try {
    const parsed = JSON.parse(line);
    const obj = (queuedPromptAsUserEntry(parsed) ?? parsed) as TranscriptMessage & { summary?: string; aiTitle?: string; isMeta?: boolean };
    if (obj.type === 'user' || obj.type === 'assistant') {
      // Only an identical record with the same native identity is a replay.
      // Equal text and nearby timestamps can belong to independent inputs.
      if (obj.type === 'user' && fold.raw.length > 0) {
        const prev = fold.raw[fold.raw.length - 1];
        if (
          prev.type === 'user' &&
          obj.uuid && prev.uuid === obj.uuid &&
          JSON.stringify(prev.message?.content) === JSON.stringify(obj.message?.content)
        ) {
          return; // skip duplicate
        }
      }
      fold.raw.push(obj);
      fold.hash.update(line).update('\n');
      // Only user records carry a source prefix (convertToChatMessages).
      fold.prefixes.push(obj.type === 'user' ? fold.hash.copy().digest('hex') : undefined);

      // Collect the usage of the last assistant message
      if (obj.type === 'assistant' && obj.message?.usage) {
        fold.lastUsage = obj.message.usage;
      }

      // Collect user text messages for title generation. Harness-injected entries
      // (task notifications, skill bodies, compaction notices) are not user input and
      // must not name the session — same rule the renderer and the turn splitter use.
      if (isHumanTurnStart(obj) && obj.message?.content) {
        const content = obj.message.content;
        if (typeof content === 'string') {
          fold.userTextMessages.push(content);
        } else if (Array.isArray(content)) {
          const textBlocks = content.filter((b) => b.type === 'text');
          for (const block of textBlocks) {
            if (block.text) fold.userTextMessages.push(block.text);
          }
        }
      }
    }
    // Collect the aiTitle line (cockpit/SDK runtime; stable single value, last wins)
    if (obj.type === 'ai-title' && obj.aiTitle) {
      fold.aiTitle = obj.aiTitle;
    }
    // Collect summary
    if (obj.type === 'summary' && obj.summary) {
      fold.summary = obj.summary;
    }
  } catch {
    // Ignore lines with parse errors
  }
}

/** Convert a fold into what parseTranscriptFile returns. Does not mutate the fold. */
export function finishClaudeFold(fold: ClaudeFold, page: TurnPage = {}) {
  // Conversion always runs over every record: a late tool result or task
  // notification enriches a row turns earlier, so no prefix of it is final.
  const allMessages = convertToChatMessages(fold.raw, undefined, fold.prefixes);
  const title = generateTitle(fold.aiTitle, fold.summary, fold.userTextMessages);
  // Who opened the session — read off the FIRST human message, so it is the same
  // answer on every page of a paginated read (this parse always walks the whole file).
  const bot = detectBotName(fold.userTextMessages[0]);
  return { ...pageTurns(allMessages, page), title, bot, usage: fold.lastUsage };
}

/**
 * Cut one page of turns out of a fully converted session — the slice every
 * engine's transcript is served in, so a paginated read means the same thing
 * whichever parser produced the messages.
 *
 * No `limit` and no `fromTurnIndex` returns everything. Otherwise `limit` turns
 * going back from `beforeTurnIndex` (default: the end), unless `fromTurnIndex`
 * pins the start outright.
 */
export function pageTurns(
  allMessages: ChatMessage[],
  page: TurnPage = {}
): { messages: ChatMessage[]; totalTurns: number; hasMore: boolean; startTurnIndex: number } {
  const { limit, beforeTurnIndex, fromTurnIndex } = page;
  const turns = splitTurns(allMessages);
  const totalTurns = turns.length;

  if (limit === undefined && fromTurnIndex === undefined) {
    return { messages: allMessages, totalTurns, hasMore: false, startTurnIndex: 0 };
  }

  const endIndex = beforeTurnIndex !== undefined ? beforeTurnIndex : totalTurns;
  const startIndex =
    fromTurnIndex !== undefined
      ? Math.min(Math.max(0, fromTurnIndex), endIndex)
      : Math.max(0, endIndex - (limit as number));

  return {
    messages: turns.slice(startIndex, endIndex).flat(),
    totalTurns,
    hasMore: startIndex > 0,
    startTurnIndex: startIndex,
  };
}

/** One row of the user-message index: enough to render, search and jump. */
export interface UserMessageIndexEntry {
  sourceRef?: import("../../../shared/historyReference").HistoryReference;
  /** The rendered bubble's `data-message-id`, so a jump can find it in the DOM. */
  id: string;
  /** Cursor for `beforeTurnIndex` pagination — how the client pulls this row in. */
  turnIndex: number;
  timestamp?: string;
  /** Full text, not a preview: the modal filters on it client-side. */
  content: string;
}

/**
 * Every human message of a session, in file order, with the turn index that
 * brings it into a paginated window.
 *
 * Built from the same conversion the chat renders, on purpose: `id` is exactly
 * the bubble's `data-message-id` and `turnIndex` is exactly the cursor that
 * loads it. Re-deriving either from raw jsonl is the trap convertToChatMessages
 * documents — skill bodies, task notifications and `tool_result` tails are all
 * `type:"user"` lines that are not human messages.
 */
export async function parseUserMessageIndex(
  filePath: TranscriptSource,
  engine: string, coordinateEpoch?: string
): Promise<{ entries: UserMessageIndexEntry[]; totalTurns: number; title: string }> {
  // Codex rollouts are paged the same way (session-by-path runs the parsed
  // messages through pageTurns), so turnIndex is a real cursor for every engine.
  const parsed =
    engine === 'codex'
      ? await parseCodexTranscriptFile(filePath)
      : await parseTranscriptFile(filePath);
  return userMessageIndexOf(splitTurns(historyReferences(parsed.messages, coordinateEpoch)), parsed.title);
}

/**
 * The index rows of already referenced turns — `historyProjection(...).turns`,
 * which is exactly what the history page is cut from, so a row's turnIndex is
 * the cursor that loads it. The user-messages route builds it from the shared
 * parse (readParsedHistory) instead of parsing the transcript again.
 */
export function userMessageIndexOf(turns: ChatMessage[][], title: string): { entries: UserMessageIndexEntry[]; totalTurns: number; title: string } {
  const entries: UserMessageIndexEntry[] = [];
  turns.forEach((turn, turnIndex) => {
    // Steering inputs remain individually searchable within their shared task.
    for (const message of turn) {
      if (message.role !== 'user') continue;
      entries.push({ id: message.id, turnIndex, timestamp: message.timestamp, content: message.content, sourceRef: message.sourceRef });
    }
  });
  return { entries, totalTurns: turns.length, title };
}

// Plain text of a user message, whether string- or block-form.
function messageText(msg: TranscriptMessage): string {
  const c = msg.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((b) => b.type === 'text').map((b) => b.text || '').join('\n');
  return '';
}

// Build a muted system-event row from an injected message (task-notification / meta).
function buildSystemEvent(msg: TranscriptMessage, kind: 'task-notification' | 'meta', sourceIndex: number): ChatMessage | null {
  const raw = messageText(msg);
  if (kind === 'task-notification') {
    const summary = raw.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim();
    const status = raw.match(/<status>([\s\S]*?)<\/status>/)?.[1]?.trim();
    return {
      id: msg.uuid || `sysevent-legacy-${sourceIndex}`,
      role: 'system',
      content: summary || raw.trim().slice(0, 200),
      timestamp: msg.timestamp,
      systemEvent: { kind: 'task-notification', detail: raw.trim(), ...(status ? { status } : {}) },
    };
  }
  const text = raw.trim();
  if (!text) return null;
  return {
    id: msg.uuid || `sysevent-legacy-${sourceIndex}`,
    role: 'system',
    content: text,
    timestamp: msg.timestamp,
    systemEvent: { kind: 'meta' },
  };
}

/**
 * `sourceLines`, when given, holds the transcript line each raw message was
 * parsed from (index-aligned). The source hash only has to identify the record
 * sequence, and the line already does; re-serializing every record cost a
 * third of a long session's parse. Callers without lines (Pi) hash the record.
 * Prefix hashes are only compared within one server process (the coordinate
 * epoch carries the pid), so the input change invalidates nothing persisted.
 */
function convertToChatMessages(rawMessages: TranscriptMessage[], sourceLines?: string[], sourcePrefixes?: (string | undefined)[]): ChatMessage[] {
  const chatMessages: ChatMessage[] = [];
  let currentAssistantMessage: ChatMessage | null = null;
  // See history.ts / assistantText.ts: paragraph-break only across a tool_use.
  let toolSinceText = false;
  const toolResults = new Map<string, string>();
  // Failure / exit signal per tool call — verification evidence for decision-mode review.
  const toolOutcomes = new Map<string, { isError?: boolean; exitCode?: number }>();
  // Skill bodies, keyed by the tool call (sourceToolUseID) that loaded them — folded
  // into that tool call instead of being rendered as a user bubble.
  const skillContents = new Map<string, string>();
  // Background tasks a tool call spawned, keyed by that call. Rebuilt from the transcript so a
  // reload agrees with what the live `system/task_*` stream put on screen: the launch receipt
  // opens the entry as `unknown`, the matching `<task-notification>` settles it. Never `running`
  // — that status is a live claim only the owning process may make; see TaskStatus.
  const spawnedTasks = new Map<string, ToolCallTask>();

  // First pass: collect all tool results + skill bodies + spawned-task state (file order, so a
  // notification always lands after the launch that opened its entry)
  for (const msg of rawMessages) {
    if (msg.type === 'user' && msg.message?.content && Array.isArray(msg.message.content)) {
      for (const block of msg.message.content) {
        if (block.type === 'tool_result' && block.tool_use_id) {
          toolResults.set(block.tool_use_id, block.content || '');
          {
            const outcome: { isError?: boolean; exitCode?: number } = {};
            if (typeof block.is_error === 'boolean') outcome.isError = block.is_error;
            const exit = (block as { exit_code?: unknown }).exit_code;
            if (typeof exit === 'number') outcome.exitCode = exit;
            if (outcome.isError !== undefined || outcome.exitCode !== undefined) toolOutcomes.set(block.tool_use_id, outcome);
          }
          const taskId = asyncLaunchTaskId(msg.toolUseResult);
          // 'unknown', never 'running': this is a receipt, not a heartbeat. See TaskStatus.
          if (taskId) spawnedTasks.set(block.tool_use_id, { status: 'unknown', id: taskId });
        }
      }
    }
    if (msg.type === 'user' && injectionKind(msg) === 'task-notification') {
      const note = parseTaskNotification(messageText(msg));
      if (note?.toolUseId && note.status) {
        spawnedTasks.set(note.toolUseId, {
          ...spawnedTasks.get(note.toolUseId),
          status: note.status,
          ...(note.taskId ? { id: note.taskId } : {}),
          ...(note.summary ? { summary: note.summary } : {}),
        });
      }
    }
    if (msg.type === 'user' && injectionKind(msg) === 'skill' && msg.sourceToolUseID) {
      const text = messageText(msg);
      if (text) skillContents.set(msg.sourceToolUseID, text);
    }
  }

  // Hash source records before projecting them: late tool results and task
  // notifications may enrich earlier rendered rows without changing their source.
  // A fold (ClaudeFold) has already taken every prefix; otherwise hash here.
  const sourceHash = sourcePrefixes ? null : createHash('sha256');
  const prefixAt = (index: number) => sourcePrefixes ? sourcePrefixes[index] : sourceHash!.copy().digest('hex');
  // Second pass: source positions keep legacy inputs without UUIDs distinct and stable.
  for (const [sourceIndex, msg] of rawMessages.entries()) {
    sourceHash?.update(sourceLines?.[sourceIndex] ?? JSON.stringify(msg)).update('\n');
    // Handle user text messages
    if (msg.type === 'user' && msg.message?.role === 'user' && msg.message?.content) {
      // Route harness-injected messages out of the user-bubble bucket.
      const injected = injectionKind(msg);
      if (injected) {
        // Skill bodies are folded into their originating tool call (collected above).
        // task-notification / meta become a muted system-event row.
        if (injected !== 'skill') {
          const ev = buildSystemEvent(msg, injected, sourceIndex);
          if (ev) {
            if (currentAssistantMessage) {
              chatMessages.push(currentAssistantMessage);
              currentAssistantMessage = null;
            }
            chatMessages.push(ev);
          }
        }
        continue;
      }
      const content = msg.message.content;
      if (typeof content === 'string') {
        if (currentAssistantMessage) {
          chatMessages.push(currentAssistantMessage);
          currentAssistantMessage = null;
        }

        const userMessage: ChatMessage = {
          id: msg.uuid || `user-legacy-${sourceIndex}`,
          sourceId: msg.sourceId ?? msg.uuid,
          sourcePrefix: prefixAt(sourceIndex),
          role: 'user',
          content: content,
          timestamp: msg.timestamp,
        };
        chatMessages.push(userMessage);
        continue;
      }

      if (!Array.isArray(content)) continue;

      const textBlocks = content.filter((b) => b.type === 'text');
      const imageBlocks = content.filter((b) => b.type === 'image' && b.source);

      if (textBlocks.length > 0 || imageBlocks.length > 0) {
        if (currentAssistantMessage) {
          chatMessages.push(currentAssistantMessage);
          currentAssistantMessage = null;
        }

        const userMessage: ChatMessage = {
          id: msg.uuid || `user-legacy-${sourceIndex}`,
          sourceId: msg.sourceId ?? msg.uuid,
          sourcePrefix: prefixAt(sourceIndex),
          role: 'user',
          content: textBlocks.map((b) => b.text || '').join('\n'),
          timestamp: msg.timestamp,
        };

        if (imageBlocks.length > 0) {
          userMessage.images = imageBlocks.map((b) => ({
            type: 'base64' as const,
            media_type: (b.source?.media_type || 'image/png') as MessageImage['media_type'],
            data: b.source?.data || '',
          }));
        }

        chatMessages.push(userMessage);
      }
    }

    // Handle assistant messages
    if (msg.type === 'assistant' && msg.message?.content) {
      const content = msg.message.content;
      if (!Array.isArray(content)) continue;

      const textBlocks = content.filter((b) => b.type === 'text');
      const toolBlocks = content.filter((b) => b.type === 'tool_use');

      if (textBlocks.length > 0) {
        const entryText = textBlocks.map((b) => b.text || '').join('');
        if (currentAssistantMessage) {
          currentAssistantMessage.content = joinAssistantText(currentAssistantMessage.content, entryText, toolSinceText);
          currentAssistantMessage.parts = appendTextPart(currentAssistantMessage.parts, entryText, toolSinceText);
        } else {
          currentAssistantMessage = {
            id: msg.uuid || `assistant-legacy-${sourceIndex}`,
            role: 'assistant',
            content: entryText,
            parts: appendTextPart([], entryText),
            timestamp: msg.timestamp,
            toolCalls: [],
          };
        }
        if (msg.message.errorMessage) currentAssistantMessage.streamError = msg.message.errorMessage;
        toolSinceText = false;
      }

      if (toolBlocks.length > 0) {
        if (!currentAssistantMessage) {
          currentAssistantMessage = {
            id: msg.uuid || `assistant-legacy-${sourceIndex}`,
            role: 'assistant',
            content: '',
            parts: [],
            timestamp: msg.timestamp,
            toolCalls: [],
          };
        }
        toolSinceText = true;

        for (const tool of toolBlocks) {
          if (tool.name && tool.id) {
            currentAssistantMessage.parts = appendToolPart(currentAssistantMessage.parts, tool.id);
            currentAssistantMessage.toolCalls!.push({
              id: tool.id,
              timestamp: msg.timestamp,
              name: tool.name,
              input: tool.input || {},
              result: toolResults.get(tool.id),
              isLoading: false,
              ...toolOutcomes.get(tool.id),
              ...(spawnedTasks.has(tool.id) ? { task: spawnedTasks.get(tool.id) } : {}),
              ...(skillContents.has(tool.id) ? { skillContent: skillContents.get(tool.id) } : {}),
            });
          }
        }
      }
    }
  }

  if (currentAssistantMessage) {
    chatMessages.push(currentAssistantMessage);
  }

  return chatMessages;
}

// ============================================
// Codex session transcript parser
// ============================================

interface CodexPayload extends CodexUserMessage {
  id?: string;
  turn_id?: string;
  type?: string;
  role?: string;
  name?: string;
  /** `mcp__<server>` for MCP calls, `multi_agent_v1` for sub-agent tools. */
  namespace?: string;
  arguments?: string;
  /** custom_tool_call body: an apply_patch patch, or (5.6+) an `exec` JS script. */
  input?: string;
  call_id?: string;
  /** String for function_call_output; content blocks for custom_tool_call_output. */
  output?: string | Array<{ type?: string; text?: string }>;
  // web_search_end (an event_msg, not a response_item) — the only persisted web
  // search line carrying both the stable `ws_…` id and the query.
  query?: string;
  action?: { type?: string; query?: string; queries?: string[]; url?: string };
  // sub_agent_activity (event_msg) — `event_id` is the spawning call_id.
  event_id?: string;
  agent_thread_id?: string;
  agent_path?: string;
  // agent_message (response_item) — a sub-agent reporting to its parent.
  author?: string;
  recipient?: string;
  // task_complete (event_msg) — set when the turn ended in failure (server
  // overload, rate limit, aborted stream). The ONLY on-disk record of the reason.
  error?: { message?: string };
  // item_completed (event_msg) — written only by the app-server transport, and
  // the sole source of tool bubbles. Self-sufficient: id, input and result.
  item?: CodexItemLike;
}

export async function parseCodexTranscriptFile(
  filePath: TranscriptSource
): Promise<{ messages: ChatMessage[]; title: string; bot?: string; usage?: TokenUsage }> {
  const rl = transcriptLines(filePath);
  const sourceHash = createHash('sha256');

  const messages: ChatMessage[] = [];
  let currentAssistant: ChatMessage | null = null;
  // Kept beside the title because the title is truncated and lowercase-`@name`
  // detection needs the line as written.
  let firstUserText: string | null = null;
  let lastUsage: TokenUsage | undefined;
  let msgCounter = 0;
  let taskIndex = 0;
  let taskStartedAt: string | undefined;
  let sourceTaskId: string | undefined;

  // Sub-agent wiring. All three are session-scoped, not per-message: a `wait_agent`
  // routinely lands in a later turn (so a later assistant message) than the
  // `spawn_agent` whose bubble it completes. The maps hold live references into
  // `messages`, so filling a result later mutates the already-pushed bubble.
  const spawnByCallId = new Map<string, CodexToolCall>();
  const agentToCall = new Map<string, CodexToolCall>();
  const waitCallIds = new Set<string>();

  /**
   * Tool bubbles come from `event_msg/item_completed`, which carries a call's
   * id, its input and its result in ONE record — the same record the live
   * engine draws from, through the same `codexItemBubble`. That is what makes a
   * bubble identical live and after a reload without anything being rewritten.
   *
   * Two kinds of call never get an item, so they are built from their
   * `response_item` instead and are the only reason a call_id index survives:
   *
   *   - an `exec` script that runs no command line (`write_stdin`,
   *     `create_goal`, or a body too dynamic to read) — measured at ~5% of exec
   *     calls, and today they draw a history bubble the live stream never had;
   *   - a `spawn_agent`, whose own arguments live on the call line while the
   *     item carries only thread ids and states.
   */
  const toolByCallId = new Map<string, CodexToolCall>();
  /**
   * Ids already drawn this session. A web search is recorded twice by the two
   * transports — `event_msg/web_search_end` and an `item_completed` — under the
   * SAME `ws_…` id, so a session resumed across the transport change could
   * otherwise draw it twice.
   */
  const drawnToolIds = new Set<string>();
  // A sub-agent is addressed by its path (`/root/cr_static`), not its thread id, (`/root/cr_static`), not its thread id,
  // in the agent_message that carries its report.
  const agentPathToCall = new Map<string, CodexToolCall>();

  const flushAssistant = () => {
    if (currentAssistant) {
      messages.push(currentAssistant);
      currentAssistant = null;
    }
  };

  const ensureAssistant = (timestamp?: string): ChatMessage => {
    if (!currentAssistant) {
      currentAssistant = {
        id: `codex-assistant-${msgCounter++}`,
        role: 'assistant',
        content: '',
        parts: [],
        toolCalls: [],
        timestamp,
        turnId: `codex-task-${taskIndex}`,
        turnStartedAt: taskStartedAt,
        sourceTaskId,
      };
    }
    return currentAssistant;
  };

  for await (const line of rl) {
    if (!line.trim()) continue;
    let entry: { timestamp?: string; type?: string; payload?: CodexPayload };
    try {
      entry = JSON.parse(line);
    } catch { continue; }

    // The line identifies the record as well as a re-serialization would, for free.
    sourceHash.update(line).update('\n');
    const { type, payload, timestamp } = entry;
    if (!payload) continue;

    // Keep late tool completions with the preceding task until the next starts.
    // With no task markers the rollout is one atomic unit, as in codexFork.
    if (type === 'event_msg' && payload.type === 'task_started') {
      flushAssistant();
      taskIndex++;
      taskStartedAt = timestamp;
      sourceTaskId = payload.turn_id;
    }

    if (type === 'response_item') {
      // User message
      if (payload.type === 'message' && payload.role === 'user') {
        const precedingNotices: ChatMessage[] = [];
        for (const event of projectCodexUserMessage(payload)) {
          if (event.kind !== 'prompt') {
            const notice: CodexSubagentNotice = event.kind === 'notice' ? event.notice : { summary: event.detail.split('\n')[0], detail: event.detail };
            flushAssistant();
            const message: ChatMessage = {
              id: `codex-system-${msgCounter++}`,
              role: 'system',
              content: notice.summary,
              timestamp,
              turnId: `codex-task-${taskIndex}`,
              turnStartedAt: taskStartedAt,
        sourceTaskId,
              systemEvent: { kind: event.kind === 'notice' ? 'task-notification' : 'meta', detail: notice.detail, ...(notice.status ? { status: notice.status } : {}) },
            };
            messages.push(message);
            precedingNotices.push(message);
            continue;
          }
          const { text, images } = extractCodexUserContent(event.blocks);
          const prompt = codexPromptText(text, images.length);
          if (prompt === null) continue;

          flushAssistant();
          const message: ChatMessage = {
            id: `codex-user-${msgCounter++}`,
            sourceId: payload.id,
            sourcePrefix: sourceHash.copy().digest('hex'),
            role: 'user',
            content: text,
            ...(images.length > 0 ? { images } : {}),
            timestamp,
            turnId: `codex-task-${taskIndex}`,
            turnStartedAt: taskStartedAt,
        sourceTaskId,
          };
          for (const notice of precedingNotices) notice.turnUserId = message.id;
          messages.push(message);
          // First real user message becomes the title.
          if (firstUserText === null) firstUserText = prompt;
        }
      }

      // Assistant text message
      if (payload.type === 'message' && payload.role === 'assistant') {
        const text = payload.content
          ?.filter(c => c.type === 'output_text' && c.text)
          .map(c => c.text!)
          .join('') || '';
        if (text) {
          // Every Codex message is its own segment, tool between or not: two
          // commentary messages around a tool-less `exec` poll would otherwise
          // glue into one line. Matches the live `content_block_stop` break.
          const assistant = ensureAssistant(timestamp);
          assistant.content = joinAssistantText(assistant.content || '', text, true);
          assistant.parts = appendTextPart(assistant.parts, text, true);
        }
      }

      // Reasoning
      if (payload.type === 'reasoning') {
        // Skip reasoning for now (could render as collapsed block later)
      }

      // A sub-agent reporting back (0.147+). Its report is no longer part of
      // wait_agent's output, so this line is what completes the Task bubble its
      // spawn_agent created. No bubble of its own: the report belongs to that one.
      if (payload.type === CODEX_AGENT_MESSAGE_TYPE) {
        const report = parseCodexAgentMessage(payload);
        if (report?.final && report.text) {
          const tc = agentPathToCall.get(report.author);
          if (tc) tc.result = report.text;
        }
      }

      // Tool call (function_call). Only `spawn_agent` draws its bubble here:
      // its arguments exist nowhere else. Every other named tool (MCP included)
      // arrives as a completed item, which carries input AND result together.
      if (payload.type === 'function_call' && payload.name) {
        const fnName = payload.name;
        if (fnName === CODEX_WAIT_FN_NAME && payload.call_id) waitCallIds.add(payload.call_id);

        if (fnName === CODEX_SPAWN_FN_NAME) {
          const assistant = ensureAssistant(timestamp);
          let input: Record<string, unknown> = {};
          try { input = JSON.parse(payload.arguments || '{}'); } catch { /* */ }
          assistant.toolCalls = assistant.toolCalls || [];
          const callId = payload.call_id || `tool-${msgCounter++}`;
          assistant.parts = appendToolPart(assistant.parts, callId);
          const toolCall: CodexToolCall = {
            id: callId,
            timestamp,
            name: normalizeCodexToolName(fnName),
            input: normalizeCodexToolInput(fnName, input),
            isLoading: false,
          };
          assistant.toolCalls.push(toolCall);
          toolByCallId.set(callId, toolCall);
          spawnByCallId.set(callId, toolCall);
        }
      }

      // Tool result (function_call_output)
      if (payload.type === 'function_call_output' && payload.call_id) {
        const callId = payload.call_id;
        const spawned = spawnByCallId.get(callId);
        const output = codexToolOutputText(payload.output);

        if (spawned) {
          // `spawn_agent`'s output is bookkeeping (`{agent_id, nickname}`), not a report,
          // so it deliberately does NOT become the bubble's result: the report arrives
          // later, from the wait_agent that collects this agent. Leaving `result` unset
          // until then is also what keeps the drill-in view polling the sub-agent's
          // still-growing rollout — including for an agent that was never waited on.
          const parsed = parseCodexSpawnOutput(output);
          if (parsed) {
            agentToCall.set(parsed.agentId, spawned);
            spawned.input = {
              ...spawned.input,
              agent_id: parsed.agentId,
              description: codexSpawnDescription(
                parsed.nickname,
                typeof spawned.input.subagent_type === 'string' ? spawned.input.subagent_type : undefined,
                typeof spawned.input.prompt === 'string' ? spawned.input.prompt : ''
              ),
            };
          }
        } else if (waitCallIds.has(callId)) {
          // Route each agent's report onto the bubble its spawn_agent created. Agents
          // spawned in an earlier turn are not in the map (codex cannot reach them across
          // an `exec resume` either) and are simply skipped.
          for (const state of parseCodexWaitOutput(output)) {
            if (!state.done) continue;
            const tc = agentToCall.get(state.agentId);
            if (tc) tc.result = codexAgentResultText(state);
          }
        } else {
          ensureAssistant(timestamp);
          const tc = toolByCallId.get(callId);
          if (tc) {
            tc.result = output;
            tc.isLoading = false;
          }
        }
      }

      /**
       * The exception path: a custom tool call that will never produce an item.
       *
       * gpt-5.6 routes everything through one freeform `exec` script, and only
       * the bodies that actually run a command line or apply a patch yield a
       * `command_execution` / `file_change` item. The rest — `write_stdin`,
       * `create_goal`, a body too dynamic to read statically — measured at ~5%
       * of exec calls, produce nothing, and would otherwise vanish. A name
       * outside CODEX_CUSTOM_TOOL_NAMES is the same case: unknown shape, no
       * item, but the call did happen.
       *
       * Anything that WILL get an item is skipped here on purpose; letting both
       * paths draw it is how a turn ends up with the same call twice.
       */
      if (payload.type === 'custom_tool_call' && payload.name) {
        const known = CODEX_CUSTOM_TOOL_NAMES.has(payload.name);
        const isExecScript = payload.name === CODEX_EXEC_SCRIPT_FN_NAME;
        // Only a body that runs a command line or applies a patch yields an
        // item. `other` (a named tool like write_stdin) and `unknown` (a body
        // too dynamic to read) both yield nothing — the same split the rollout
        // reader used to make before the ids made it unnecessary.
        const execKind = isExecScript ? parseCodexExecScript(payload.input || '').kind : null;
        const producesItem = known && (!isExecScript || execKind === 'exec' || execKind === 'patch');

        if (!producesItem) {
          const assistant = ensureAssistant(timestamp);
          assistant.toolCalls = assistant.toolCalls || [];
          const callId = payload.call_id || `tool-${msgCounter++}`;
          assistant.parts = appendToolPart(assistant.parts, callId);
          const { name, input } = !known
            ? { name: payload.name, input: { input: payload.input || '' } }
            : codexExecScriptCall(payload.input || '');
          const customCall: CodexToolCall = { id: callId, timestamp, name, input, isLoading: false };
          assistant.toolCalls.push(customCall);
          toolByCallId.set(callId, customCall);
        }
      }

      // Custom tool call result (apply_patch / exec output)
      if (payload.type === 'custom_tool_call_output' && payload.call_id) {
        ensureAssistant(timestamp);
        const tc = toolByCallId.get(payload.call_id);
        if (tc) {
          tc.result = codexToolOutputText(payload.output);
          tc.isLoading = false;
        }
      }

      // Any other response_item carrying a call_id is a tool call we have no branch
      // for (see parseCodexUnknownCall). Render it under its raw type rather than
      // dropping it — that is how `tool_search_call` stayed invisible since 0.141.
      // A shared call_id means this is the paired output, not a second call.
      // codexFork's walker mirrors this, or a fork cuts at the wrong message.
      const unknownCall = parseCodexUnknownCall(payload);
      if (unknownCall) {
        const assistant = ensureAssistant(timestamp);
        const existing = toolByCallId.get(unknownCall.callId);
        if (existing) {
          existing.result = codexUnknownCallResult(payload as unknown as Record<string, unknown>);
          existing.isLoading = false;
        } else {
          assistant.toolCalls = assistant.toolCalls || [];
          assistant.parts = appendToolPart(assistant.parts, unknownCall.callId);
          const unknownTool: CodexToolCall = {
            id: unknownCall.callId,
            timestamp,
            name: unknownCall.name,
            input: unknownCall.input,
            isLoading: false,
          };
          assistant.toolCalls.push(unknownTool);
          toolByCallId.set(unknownCall.callId, unknownTool);
        }
      }
    }

    // Sub-agent start (0.147+). The only line binding a spawn's call_id to the thread
    // it created, which is what both the drill-in and the report routing key off. It
    // creates no message of its own — codexFork's line walker therefore needs no
    // matching branch.
    if (type === 'event_msg') {
      const activity = parseCodexSubAgentActivity(payload);
      const spawned = activity ? spawnByCallId.get(activity.callId) : undefined;
      if (activity && spawned) {
        agentToCall.set(activity.agentThreadId, spawned);
        if (activity.agentPath) agentPathToCall.set(activity.agentPath, spawned);
        // Same key the ≤ 0.14x path sets from spawn_agent's output: the client uses
        // it to tell a spawned agent from one that never started.
        spawned.input = { ...spawned.input, agent_id: activity.agentThreadId };
      }
    }

    /**
     * The tool bubbles. `item_completed` carries the call's id, its input and
     * its result in one record, and `codexItemBubble` is the same function the
     * live engine draws from — so a bubble is identical live and after a reload,
     * with nothing rewritten in between.
     *
     * Written only by the app-server transport. A rollout from the old `exec`
     * transport has none of these lines and therefore no tool bubbles; that is
     * the deliberate cost of not carrying a second, contradictory code path.
     */
    if (type === 'event_msg' && payload.type === 'item_completed' && payload.item) {
      const bubble = codexItemBubble(payload.item as CodexItemLike);
      if (bubble && !drawnToolIds.has(bubble.id)) {
        drawnToolIds.add(bubble.id);
        const assistant = ensureAssistant(timestamp);
        assistant.toolCalls = assistant.toolCalls || [];
        assistant.parts = appendToolPart(assistant.parts, bubble.id);
        assistant.toolCalls.push({
          id: bubble.id,
          timestamp,
          name: bubble.name,
          input: bubble.input,
          result: bubble.result,
          isLoading: false,
          ...(typeof bubble.exitCode === 'number' ? { exitCode: bubble.exitCode } : {}),
        });
      }
    }

    // Web search. Unlike every other tool this is NOT persisted as a function_call:
    // the `response_item`/`web_search_call` line has no id at all, so the only usable
    // record is this event_msg — which carries the same `ws_…` id the live item uses.
    if (type === 'event_msg' && payload.type === 'web_search_end' && payload.call_id
        && !drawnToolIds.has(payload.call_id)) {
      drawnToolIds.add(payload.call_id);
      const assistant = ensureAssistant(timestamp);
      const { name, input, result } = codexWebSearchCall(payload.query, payload.action);
      assistant.toolCalls = assistant.toolCalls || [];
      assistant.parts = appendToolPart(assistant.parts, payload.call_id);
      assistant.toolCalls.push({ id: payload.call_id, timestamp, name, input, result, isLoading: false });
    }

    // A failed turn. codex records the reason ONLY here — the CLI exits non-zero with
    // it absent from stderr, so the SDK's thrown Error carries no reason at all and the
    // live ⚠️ banner (orchestrator → applyStreamEvent) reads "exited with code 1".
    // Without this branch the reason is lost on reload and the turn replays as its last
    // tool call and nothing else. Same shape as applyStreamEvent's banner so `content`
    // stays byte-identical to deriveContent(parts); codexFork mirrors it (see the
    // ensureCodexAssistantId call there) or msgCounter drifts and forks cut wrong.
    if (type === 'event_msg' && payload.type === 'task_complete' && payload.error?.message) {
      const assistant = ensureAssistant(timestamp);
      const banner = `⚠️ ${payload.error.message}`;
      assistant.streamError = payload.error.message;
      assistant.content = joinAssistantText(assistant.content || '', banner, true);
      assistant.parts = appendTextPart(assistant.parts, banner, true);
    }

    // Usage. codex reports it per request on an `event_msg`/`token_count` line; the
    // last one wins, which is the current context size (see parseCodexTokenUsage).
    if (type === 'event_msg') {
      const usage = parseCodexTokenUsage(payload);
      if (usage) lastUsage = usage;
    }

    // `response_completed` is claude-era plumbing kept for old transcripts only: no
    // codex version in the local corpus (0.94 → 0.147, 148 rollouts) writes it, so
    // this is also why usage had to move to token_count above.
    if (type === 'response_completed') {
      const usage = (payload as Record<string, unknown>).usage as TokenUsage | undefined;
      if (usage) lastUsage = usage;
      flushAssistant();
    }
  }

  flushAssistant();

  for (const turn of splitTurns(messages)) {
    const userCount = turn.filter((message) => message.role === 'user').length;
    for (const message of turn) message.turnUserCount = userCount;
  }

  return { messages, title: generateCodexTitle(firstUserText), bot: detectBotName(firstUserText), usage: lastUsage };
}
