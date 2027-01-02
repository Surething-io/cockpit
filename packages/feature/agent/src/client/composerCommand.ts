/**
 * Commands the desktop composer handles itself instead of sending as text — the ONE
 * parser for them, shared by a send now (Chat.wrappedHandleSend) and a queued send
 * (useQueuedSend), so a message means the same thing either way.
 *
 * Slash commands and skills are NOT here: the server expands those at dispatch, for
 * every path alike.
 */
export type ComposerCommand =
  /** `/plan` — turn plan mode on, send nothing. */
  | { kind: 'plan-on' }
  /** `/plan off` — turn plan mode off, send nothing. */
  | { kind: 'plan-off' }
  /** `/plan <task>` — plan mode on, and send <task> in plan mode. */
  | { kind: 'plan-task'; task: string }
  | { kind: 'text'; text: string };

export function parseComposerCommand(content: string, supportsPlanMode: boolean): ComposerCommand {
  // `/plan` lives on the plan toggle of engines that have one; elsewhere it is plain text.
  if (supportsPlanMode) {
    const plan = /^\/plan(?:\s+([\s\S]*))?$/.exec(content.trim());
    if (plan) {
      const rest = (plan[1] ?? '').trim();
      if (rest.toLowerCase() === 'off') return { kind: 'plan-off' };
      if (rest === '') return { kind: 'plan-on' };
      return { kind: 'plan-task', task: rest };
    }
  }
  return { kind: 'text', text: content };
}

/** A message as it waits in the queue: its text, and plan mode when it asked for it. */
export type QueuedForm =
  | { ok: true; text: string; planMode?: true }
  /** Cannot mean the same thing later: refused rather than sent with another meaning. */
  | { ok: false };

/**
 * What a message becomes when it is queued. Exhaustive on purpose: a new composer
 * command that is not given a queued meaning here fails to compile.
 *
 *  - `/plan <task>`: the task, in plan mode — exactly what sending it now does.
 *  - `/plan`, `/plan off`: refused — they change the toggle, they are not a message.
 */
export function toQueuedForm(command: ComposerCommand): QueuedForm {
  switch (command.kind) {
    case 'text': return { ok: true, text: command.text };
    case 'plan-task': return { ok: true, text: command.task, planMode: true };
    case 'plan-on':
    case 'plan-off': return { ok: false };
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}
