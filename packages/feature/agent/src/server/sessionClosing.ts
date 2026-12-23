/**
 * How a session's last turn closed: what it said at the very end, and whether
 * that leaves the next move to the user. Pure; reads raw transcript entries.
 *
 * No engine records "waiting for the user": a turn that ends on a question ends
 * like any other. So there are three signals, from certain to likely:
 *   plan      the turn's last tool call presented a plan (ExitPlanMode)
 *   question  the turn's last act was the ask-the-user tool
 *   reply     the turn finished and its closing paragraph asks something
 * `reply` reads punctuation, so it can miss ("tell me and I'll start") or be
 * wrong; `ending` always goes with it for the reader to judge.
 */
import type { WaitingFor } from '@cockpit/effect-services';

export interface SessionClosing { waitingFor: WaitingFor | null; ending: string | null }

type RawEntry = { readonly [key: string]: unknown };
interface Block { type?: string; text?: string; name?: string; input?: { plan?: unknown; questions?: unknown } }

const ENDING_MAX = 300;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)、])\s*/;
/** A question mark that ends a sentence — an ASCII one inside a URL or a pattern does not. */
const QUESTION = /？|\?(?=$|[\s"'”’」』)）\]*_`。，])/m;

/** The last paragraph, with the one before it when it is only a list of choices. */
export function closingParagraph(text: string): string {
  const blocks = text.replace(/```[\s\S]*?(?:```|$)/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter((b) => b && !/^[-*_]{3,}$/.test(b));
  let start = blocks.length - 1;
  while (start > 0 && blocks[start].split('\n').every((line) => LIST_ITEM.test(line))) start--;
  return blocks.slice(Math.max(0, start)).join('\n');
}

export const asksUser = (text: string): boolean => QUESTION.test(closingParagraph(text));

const clip = (text: string): string | null => {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  const chars = [...flat];
  return chars.length <= ENDING_MAX ? flat : `${chars.slice(0, ENDING_MAX).join('')}…`;
};

/** The assistant's blocks in one raw entry, whichever format wrote it. */
function assistantBlocks(entry: RawEntry): Block[] {
  if (entry.isSidechain || entry.isMeta) return [];
  const payload = entry.payload as { type?: string; role?: string; content?: Block[] } | undefined;
  if (entry.type === 'response_item' && payload?.type === 'message' && payload.role === 'assistant') {
    return (payload.content ?? []).filter((b) => b.type === 'output_text').map((b) => ({ type: 'text', text: b.text }));
  }
  const message = entry.message as { role?: string; content?: unknown } | undefined;
  if (entry.type !== 'assistant' && !(entry.type === 'message' && message?.role === 'assistant')) return [];
  if (typeof message?.content === 'string') return [{ type: 'text', text: message.content }];
  return Array.isArray(message?.content) ? message.content as Block[] : [];
}

/**
 * The closing of the turn these entries end with. `finished`: the engine
 * recorded a normal end. Without one, last words are not read as a question; a
 * plan or an asked question still waits, since presenting one is what cuts the turn.
 *
 * What ends the wait differs. A question is answered inside its turn, so anything
 * the model says or does next means it moved on. A plan is answered only by the
 * user's next message: its tool result is there at once (Claude Code), and some
 * engines comment on the plan they just presented. `isHuman` marks where a turn starts. `found` is false
 * when the entries hold neither the turn's start nor any of its text, so a
 * caller reading a file from its end knows to read further back.
 */
export function closingOf(
  entries: ReadonlyArray<RawEntry>,
  isHuman: (entry: RawEntry) => boolean,
  finished: boolean,
): SessionClosing & { found: boolean } {
  const start = entries.findLastIndex(isHuman);
  const blocks = entries.slice(start + 1).flatMap(assistantBlocks);
  const text = blocks.findLast((b) => b.type === 'text' && b.text?.trim())?.text ?? '';
  const toolAt = blocks.findLastIndex((b) => b.type === 'tool_use');
  const tool = blocks[toolAt];
  const spokeAfter = blocks.slice(toolAt + 1).some((b) => b.type === 'text' && b.text?.trim());
  const found = start >= 0 || !!text;
  if (tool?.name === 'ExitPlanMode') {
    const plan = typeof tool.input?.plan === 'string' ? tool.input.plan : text;
    return { waitingFor: 'plan', ending: clip(plan), found: true };
  }
  if (tool?.name === 'AskUserQuestion' && !spokeAfter) {
    const questions = Array.isArray(tool.input?.questions) ? tool.input.questions as { question?: unknown }[] : [];
    return { waitingFor: 'question', ending: clip(questions.map((q) => String(q?.question ?? '')).join(' ') || text), found: true };
  }
  return { waitingFor: finished && asksUser(text) ? 'reply' : null, ending: clip(closingParagraph(text)), found };
}
