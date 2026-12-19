/**
 * Antigravity subagent transcripts. A subagent is its own native conversation; agy keeps a
 * readable step log for it at `brain/<id>/.system_generated/logs/transcript_full.jsonl`
 * (verified on agy 1.6.1): a model step lists its `tool_calls` (name + args), and the steps
 * after it carry those calls' results in order.
 *
 * Linking. The ACP stream reports no child id, so when a turn ends its root-level calls are
 * matched to the children agy's conversation index (`parent_conversation_id`) shows for the
 * native conversation that ran the turn — by the child's first message, which quotes the
 * delegated prompt (`sender=<parent> … content=<prompt>`), repeated prompts pairing up in
 * order — and the result is recorded in the display transcript (`agy_subagents` line). The
 * record is what drill-in follows: it travels with its turn through fork, delete and the
 * merge of an independent turn, none of which agy's index knows about. Sessions from before
 * the record existed fall back to matching at read time, which only finds a child while the
 * session's own id is still its parent.
 *
 * Inside a subagent the log keeps each call's result ("Created the following subagent:
 * { "conversationId": … }"), so calls there get ids `agysub_<child>_<step>_<n>`, followed
 * only when the index records the child as a descendant of the recorded root child.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { object, type AcpObject } from '../server/engines/acp/client';
import { agyToolUse } from '../server/engines/agyAcp/events';
import { parseTranscriptFile } from '../server/api/session/transcriptParsers';
import { agyDataDir } from './agyNativeSessionLive';
import { agySessionPath, appendAgyTranscript } from './agySessionLive';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NESTED = /^agysub_([0-9a-f-]{36})_(\d+)_(\d+)$/i;
const CREATED = /"conversationId"\s*:\s*"([0-9a-f-]{36})"/i;
/** Native tool names whose args need a `kind` to project like the live stream does. */
const EDIT_TOOLS = new Set(['write_file']);

async function optionalText(path: string): Promise<string | undefined> {
  return readFile(path, 'utf8').catch((cause: NodeJS.ErrnoException) => { if (cause.code === 'ENOENT') return undefined; throw cause; });
}
// A live writer may have appended only part of the last JSONL record.
function records(text: string): AcpObject[] {
  const lines = text.split('\n');
  return lines.flatMap((line, index) => {
    if (!line.trim()) return [];
    try { return [object(JSON.parse(line))]; } catch (cause) { if (index === lines.length - 1) return []; throw cause; }
  });
}
const logPath = (childId: string) => join(agyDataDir(), 'brain', childId, '.system_generated', 'logs');
async function readLog(childId: string): Promise<string | undefined> {
  return await optionalText(join(logPath(childId), 'transcript_full.jsonl')) ?? await optionalText(join(logPath(childId), 'transcript.jsonl'));
}
const stepResult = (entry: AcpObject): string => String(entry.content ?? '').replace(/^(Created At|Completed At): .*\n/gm, '').trim();

type Index = { prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> }; close(): void };
/** Read agy's conversation index; undefined when it is missing or unreadable. */
function withIndex<A>(read: (db: Index) => A): A | undefined {
  const sqlite = process.getBuiltinModule('node:sqlite') as { DatabaseSync?: new (path: string, options?: { readOnly?: boolean }) => Index } | undefined;
  if (!sqlite?.DatabaseSync) return undefined;
  let db: Index;
  try { db = new sqlite.DatabaseSync(join(agyDataDir(), 'conversation_summaries.db'), { readOnly: true }); } catch { return undefined; }
  try { return read(db); } catch { return undefined; } finally { db.close(); }
}
const parentOf = (db: Index, id: string): unknown =>
  db.prepare('SELECT parent_conversation_id AS parent FROM conversation_summaries WHERE conversation_id = ?').all(id)[0]?.parent;

function isDescendant(childId: string, rootId: string): boolean {
  return withIndex((db) => {
    let current = childId;
    for (let depth = 0; depth < 8; depth++) {
      const parent = parentOf(db, current);
      if (typeof parent !== 'string' || !parent) return false;
      if (parent === rootId) return true;
      current = parent;
    }
    return false;
  }) ?? false;
}

/** Children of `parentId` delegated `prompt`, oldest first. */
async function childrenWithPrompt(parentId: string, prompt: string): Promise<string[]> {
  const children = withIndex((db) => db.prepare('SELECT conversation_id AS id FROM conversation_summaries WHERE parent_conversation_id = ?').all(parentId)
    .map((row) => row.id).filter((id): id is string => typeof id === 'string' && UUID.test(id))) ?? [];
  const matches: Array<{ id: string; at: string }> = [];
  for (const id of children) {
    const first = records(await readLog(id) ?? '').find((entry) => Number(entry.step_index) === 0);
    const task = delegatedTask(String(first?.content ?? ''));
    // Whole-prompt equality: a prompt that merely contains another must not claim its child.
    if (task?.sender === parentId && task.prompt === prompt.trim()) matches.push({ id, at: String(first?.created_at ?? '') });
  }
  return matches.sort((a, b) => a.at.localeCompare(b.at)).map((match) => match.id);
}

const LINKS = 'agy_subagents';
const taskCalls = (entries: AcpObject[]): AcpObject[] => entries
  .flatMap((entry) => Array.isArray(object(entry.message).content) ? object(entry.message).content as unknown[] : [])
  .map(object).filter((block) => block.type === 'tool_use' && block.name === 'Task' && typeof block.id === 'string');
const recordedLinks = (entries: AcpObject[]): Map<string, string> => new Map(entries
  .filter((entry) => entry.type === 'system' && entry.subtype === LINKS)
  .flatMap((entry) => Object.entries(object(entry.links)))
  .filter((pair): pair is [string, string] => typeof pair[1] === 'string' && UUID.test(pair[1])));

/**
 * Record which child each of a turn's Task calls started (see header). Called once the turn
 * has ended, when agy has indexed its children. `nativeId` is the conversation that ran the
 * turn — the session itself, or an independent turn's branch.
 */
export const linkAgySubagents = (cwd: string, sessionId: string, nativeId: string, toolUseIds: readonly string[]): Effect.Effect<void, FSError> =>
  toolUseIds.length ? Effect.tryPromise({
    try: async () => {
      const entries = records(await optionalText(agySessionPath(cwd, sessionId)) ?? '');
      const known = recordedLinks(entries);
      const taken = new Set(known.values());
      const calls = taskCalls(entries).filter((block) => toolUseIds.includes(String(block.id)) && !known.has(String(block.id)));
      const links: Record<string, string> = {};
      const byPrompt = new Map<string, string[]>();
      for (const call of calls) {
        const prompt = String(object(call.input).prompt ?? '');
        if (!prompt) continue;
        if (!byPrompt.has(prompt)) byPrompt.set(prompt, await childrenWithPrompt(nativeId, prompt));
        // A child goes to one call only, taken the moment it is assigned.
        const id = byPrompt.get(prompt)!.find((child) => !taken.has(child));
        if (!id) continue;
        taken.add(id);
        links[String(call.id)] = id;
      }
      return links;
    },
    catch: (cause) => new FSError({ path: agySessionPath(cwd, sessionId), op: 'read', cause }),
  }).pipe(Effect.flatMap((links) => Object.keys(links).length
    ? appendAgyTranscript(cwd, sessionId, { type: 'system', subtype: LINKS, links }).pipe(Effect.asVoid)
    : Effect.void)) : Effect.void;

async function findChild(cwd: string, sessionId: string, toolUseId: string): Promise<string | undefined> {
  const nested = NESTED.exec(toolUseId);
  const entries = records(await optionalText(agySessionPath(cwd, sessionId)) ?? '');
  const links = recordedLinks(entries);
  if (nested) {
    const [, parentId, step] = nested;
    // Below a recorded root child (or, for older sessions, below the session itself).
    if (![...links.values(), sessionId].some((root) => root === parentId || isDescendant(parentId, root))) return undefined;
    const steps = records(await readLog(parentId) ?? '').sort((a, b) => Number(a.step_index) - Number(b.step_index));
    const index = Number(nested[3]);
    // Results follow their model step in call order.
    const results = steps.filter((entry) => Number(entry.step_index) > Number(step) && entry.type !== 'PLANNER_RESPONSE');
    const id = CREATED.exec(String(results[index]?.content ?? ''))?.[1];
    return id && UUID.test(id) ? id : undefined;
  }
  const recorded = links.get(toolUseId);
  if (recorded) return recorded;
  // Sessions from before the record: match now, against the session's own children only.
  const tasks = taskCalls(entries);
  const index = tasks.findIndex((block) => block.id === toolUseId);
  if (index < 0) return undefined;
  const prompt = String(object(tasks[index].input).prompt ?? '');
  if (!prompt) return undefined;
  const occurrence = tasks.slice(0, index).filter((block) => object(block.input).prompt === prompt).length;
  // No nearest-guess fallback: a missing child shows nothing rather than another call's log.
  return (await childrenWithPrompt(sessionId, prompt))[occurrence];
}

/** Who delegated a subagent's task, and the task itself, from the child's first message. */
function delegatedTask(content: string): { sender: string; prompt: string } | undefined {
  const sender = /\[Message\][^\n]*?\bsender=(\S+)/.exec(content)?.[1];
  const prompt = systemMessage(content);
  return sender && prompt !== undefined ? { sender, prompt: prompt.trim() } : undefined;
}

/** The body of a system message: the preamble mentions the tag too, so take the last one. */
function systemMessage(content: string): string | undefined {
  const open = content.lastIndexOf('<SYSTEM_MESSAGE>');
  const close = content.lastIndexOf('</SYSTEM_MESSAGE>');
  if (open < 0 || close < open) return undefined;
  const body = content.slice(open + '<SYSTEM_MESSAGE>'.length, close).trim();
  // Messages between agents: "[Message] timestamp=… sender=… priority=… content=<text>".
  return body.replace(/^\[Message\][^\n]*?\bcontent=/, '');
}

/** Convert agy's step log into Claude-shaped transcript records. */
export function agyLogTranscript(childId: string, text: string): AcpObject[] {
  const transcript: AcpObject[] = [];
  const pending: string[] = [];
  let sequence = 0;
  const append = (record: AcpObject | null, timestamp: unknown) => {
    if (record) transcript.push({ ...record, uuid: `${childId}-${sequence++}`, ...(typeof timestamp === 'string' ? { timestamp } : {}) });
  };
  const entries = records(text).sort((a, b) => Number(a.step_index) - Number(b.step_index));
  for (const entry of entries) {
    const content = String(entry.content ?? '');
    if (entry.type === 'USER_INPUT' || entry.type === 'SYSTEM_MESSAGE') {
      const inner = entry.type === 'USER_INPUT'
        ? /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1]
        : systemMessage(content);
      // The task a subagent starts from arrives as its first system message.
      const isTask = entry.type === 'USER_INPUT' || !transcript.length;
      append({ type: 'user', ...(isTask ? {} : { isMeta: true }), message: { role: 'user', content: [{ type: 'text', text: (inner ?? content).trim() }] } }, entry.created_at);
      continue;
    }
    if (entry.type === 'PLANNER_RESPONSE') {
      const blocks: AcpObject[] = [];
      if (typeof entry.thinking === 'string' && entry.thinking.trim()) blocks.push({ type: 'thinking', thinking: entry.thinking });
      if (content.trim()) blocks.push({ type: 'text', text: content });
      (Array.isArray(entry.tool_calls) ? entry.tool_calls : []).forEach((call, index) => {
        const tool = object(call);
        const id = `agysub_${childId}_${String(entry.step_index)}_${index}`;
        pending.push(id);
        const name = typeof tool.name === 'string' ? tool.name : undefined;
        blocks.push({ type: 'tool_use', id, ...agyToolUse({ name, rawInput: object(tool.args), ...(name && EDIT_TOOLS.has(name) ? { kind: 'edit' } : {}) }) });
      });
      if (blocks.length) append({ type: 'assistant', message: { role: 'assistant', content: blocks } }, entry.created_at);
      continue;
    }
    const id = pending.shift();
    if (!id) continue;
    const exitCode = entry.exit_code;
    append({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: stepResult(entry),
      is_error: entry.status !== 'DONE' || (typeof exitCode === 'number' && exitCode !== 0),
      ...(typeof exitCode === 'number' ? { exit_code: exitCode } : {}) }] } }, entry.created_at);
  }
  return transcript;
}

export const readAgySubagentTranscript = (cwd: string, sessionId: string, toolUseId: string, ifFingerprint?: string) =>
  Effect.tryPromise({
    try: async () => {
      const childId = await findChild(cwd, sessionId, toolUseId);
      if (!childId) return null;
      const log = await readLog(childId) ?? '';
      const fingerprint = createHash('sha256').update(JSON.stringify([childId, log])).digest('hex');
      if (fingerprint === ifFingerprint) return { notModified: true as const, fingerprint };
      const transcript = agyLogTranscript(childId, log);
      const parsed = await parseTranscriptFile({ text: transcript.map((entry) => JSON.stringify(entry)).join('\n') });
      return { messages: parsed.messages, fingerprint, subagent: { agentType: 'Antigravity' } };
    },
    catch: (cause) => new FSError({ path: agySessionPath(cwd, sessionId), op: 'read', cause }),
  }).pipe(Effect.withSpan('agent.agy.subagentTranscript'));
