/**
 * A task checklist for Pi sessions, and the two nudges that keep it honest.
 *
 * Requirements a model reads early (the user's request, rules in an instruction file)
 * drift out of attention over a long run, and a final answer then misses them. A
 * checklist the model keeps as tool state carries them to the end: every update
 * echoes the whole list into recent context, and the user sees the progress (the
 * chat renders `TodoWrite` like Claude's, same input shape).
 *
 * Built to stay useful, not redundant, as models improve:
 * - The tool is optional and worth having on its own (progress the user can follow).
 * - Nudges fire on observed state, never on which model is running, so a model that
 *   keeps its list needs none of them:
 *   - finishing a run with forgotten items earns one follow-up turn naming them. The one
 *     item still in progress when everything else is done is not forgotten: it is the
 *     work the final answer delivers (a report, a summary), so it earns none;
 *   - a long run (NUDGE_AFTER_CALLS tool calls) with no list earns one line in a tool
 *     result, not an extra turn;
 *   - a list with open items left untouched for STALE_AFTER_CALLS tool calls earns one line
 *     the same way, so it is brought up to date during the work rather than at the end.
 * - The follow-up asks the model to check the items against the user's request, not to do
 *   them: the items are the model's own words, and "finish them" once turned an "append a
 *   fix plan" item in a review into edits nobody asked for.
 * - The nudges arrive as <system-reminder> blocks (shared/systemReminder), so the model
 *   reads them as Cockpit's, not as tool output or the user's words.
 * - Closing the last item returns one line asking to re-read the request and the
 *   instructions — in the tool result the model is reading anyway, no extra turn.
 */
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { systemReminder } from '../shared/systemReminder';

export const TODO_TOOL = 'TodoWrite';
/** Tool calls in one run, without a checklist, before the one-line hint. */
export const NUDGE_AFTER_CALLS = 10;
/** Tool calls since the last update of a list with open items, before the one-line hint. */
export const STALE_AFTER_CALLS = 30;
/** Custom message that carries the open-items follow-up (in model context, not displayed). */
export const TODO_FOLLOW_UP_MESSAGE = 'cockpit.todo-open';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';
export interface TodoItem {
  content: string;
  status: TodoStatus;
  /** Present-tense label shown while the item is in progress. */
  activeForm?: string;
}

const MARK: Record<TodoStatus, string> = { completed: '[x]', in_progress: '[>]', pending: '[ ]' };

export const openItems = (todos: readonly TodoItem[]): TodoItem[] => todos.filter((t) => t.status !== 'completed');

/**
 * Open items a run ended without: all of them, except when the only one left is in
 * progress — the final answer is that item's work.
 */
export function forgottenItems(todos: readonly TodoItem[]): TodoItem[] {
  const open = openItems(todos);
  return open.length === 1 && open[0].status === 'in_progress' ? [] : open;
}

/** What the tool returns: the whole list, and the re-read hint once every item is closed. */
export function todoResultText(todos: readonly TodoItem[]): string {
  if (!todos.length) return 'Checklist cleared.';
  const list = todos.map((t) => `${MARK[t.status]} ${t.content}`).join('\n');
  if (openItems(todos).length) return list;
  return `${list}\n\nAll items are completed. Before your final answer, re-read the user's request and the instructions you were given; if anything is not covered, add it to the list and finish it.`;
}

export function openItemsFollowUp(open: readonly TodoItem[]): string {
  return [
    'Your checklist still has open items:',
    ...open.map((t) => `- ${t.content}`),
    "Check each against the user's request. Do what the request still needs, and nothing it did not ask for (a review stays a review: no edits). "
      + 'Mark done what your answer already covers, and remove what no longer applies. '
      + 'If an item is the answer itself (a report, a summary), give that answer in full; otherwise reply only with what changed.',
  ].join('\n');
}

export const staleListHint = (calls: number, open: readonly TodoItem[]): string =>
  `${calls} tool calls since your checklist was last updated, and it still has open items: ${open.map((t) => t.content).join('; ')}. Update it with ${TODO_TOOL}: mark what is done, and adjust what has changed.`;

export const longRunHint = (calls: number): string =>
  `${calls} tool calls so far without a checklist. If this task has several parts, record them with ${TODO_TOOL}, including the rules in any instructions you were given, so none is missed.`;

/** The checklist as of the latest TodoWrite result on a session branch (oldest first). */
export function checklistFromBranch(entries: readonly unknown[]): TodoItem[] | undefined {
  let todos: TodoItem[] | undefined;
  for (const entry of entries as Array<{ type?: string; message?: { role?: string; toolName?: string; details?: { todos?: TodoItem[] } } }>) {
    const message = entry.type === 'message' ? entry.message : undefined;
    if (message?.role === 'toolResult' && message.toolName === TODO_TOOL && Array.isArray(message.details?.todos)) todos = message.details.todos;
  }
  return todos;
}

/** One instance per run: the nudges count and fire per run. */
export async function makeTodoExtension(): Promise<ExtensionFactory> {
  const { Type } = await import('typebox');
  const parameters = Type.Object({
    todos: Type.Array(Type.Object({
      content: Type.String({ minLength: 1, description: 'The item, imperative ("Run the tests")' }),
      status: Type.String({ enum: ['pending', 'in_progress', 'completed'] }),
      activeForm: Type.Optional(Type.String({ description: 'Present tense, shown while in progress ("Running the tests")' })),
    }), { description: 'The whole list; it replaces the previous one' }),
  });
  return (pi) => {
    let calls = 0;
    let usedThisRun = false;
    let hinted = false;
    // The list as last written in this run, and the tool calls made since.
    let current: TodoItem[] = [];
    let sinceUpdate = 0;
    let staleHinted = false;
    let followedUp = false;

    pi.registerTool({
      name: TODO_TOOL, label: 'Todo',
      description: 'Keep a checklist for a task with several parts; the user sees it as progress. Send the whole list each time. '
        + 'Items cover what the user asked for and each rule in instructions you were given (format, language, units, where results go), not only the steps. '
        + 'Mark an item in_progress when you start it and completed as soon as it is done. Skip the list for a task of one or two steps.',
      parameters,
      async execute(_callId, input) {
        const todos = ((input as { todos?: TodoItem[] }).todos ?? []).map((t) => ({ content: t.content, status: t.status, ...(t.activeForm && { activeForm: t.activeForm }) }));
        usedThisRun = true;
        current = todos;
        sinceUpdate = 0;
        return { content: [{ type: 'text', text: todoResultText(todos) }], details: { todos } };
      },
    });

    // A long run with no checklist, or a list left behind by the work: one line in the
    // result the model is about to read.
    pi.on('tool_result', (event) => {
      if (event.parentToolCallId || event.toolName === TODO_TOOL) return undefined;
      calls += 1;
      sinceUpdate += 1;
      const hint = (text: string) => ({ content: [...event.content, { type: 'text' as const, text: systemReminder(text) }] });
      if (!usedThisRun) {
        if (hinted || calls < NUDGE_AFTER_CALLS) return undefined;
        hinted = true;
        return hint(longRunHint(calls));
      }
      const open = openItems(current);
      if (staleHinted || !open.length || sinceUpdate < STALE_AFTER_CALLS) return undefined;
      staleHinted = true;
      return hint(staleListHint(sinceUpdate, open));
    });

    // Finishing with open items: one follow-up turn that names them.
    pi.on('agent_end', (event, ctx) => {
      if (followedUp) return;
      const last = [...event.messages].reverse().find((m): m is Extract<typeof m, { role: 'assistant' }> => m.role === 'assistant');
      if (last?.stopReason !== 'stop') return;
      const open = forgottenItems(checklistFromBranch(ctx.sessionManager.getBranch()) ?? []);
      if (!open.length) return;
      followedUp = true;
      pi.sendMessage({ customType: TODO_FOLLOW_UP_MESSAGE, content: systemReminder(openItemsFollowUp(open)), display: false }, { triggerTurn: true, deliverAs: 'followUp' });
    });
  };
}
