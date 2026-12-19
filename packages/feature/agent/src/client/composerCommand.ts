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
  /** `!<command>` — run it in the project now, then send its output (plus the note lines). */
  | { kind: 'bash'; command: string; note: string }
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
  const firstLine = content.split('\n')[0];
  if (firstLine.startsWith('!') && firstLine.length > 1) {
    const command = firstLine.slice(1).trim();
    if (command) return { kind: 'bash', command, note: content.split('\n').slice(1).join('\n').trim() };
  }
  return { kind: 'text', text: content };
}

/** A message as it waits in the queue: its text, and plan mode when it asked for it. */
export type QueuedForm =
  | { ok: true; text: string; planMode?: true }
  /** Cannot mean the same thing later: refused rather than sent with another meaning. */
  | { ok: false; reason: 'bash' | 'plan-toggle' };

/**
 * What a message becomes when it is queued. Exhaustive on purpose: a new composer
 * command that is not given a queued meaning here fails to compile.
 *
 *  - `/plan <task>`: the task, in plan mode — exactly what sending it now does.
 *  - `!command`: refused. It runs in the project when sent, and a queued message is sent
 *    by the server, which does not run composer commands.
 *  - `/plan`, `/plan off`: refused — they change the toggle, they are not a message.
 */
export function toQueuedForm(command: ComposerCommand): QueuedForm {
  switch (command.kind) {
    case 'text': return { ok: true, text: command.text };
    case 'plan-task': return { ok: true, text: command.task, planMode: true };
    case 'bash': return { ok: false, reason: 'bash' };
    case 'plan-on':
    case 'plan-off': return { ok: false, reason: 'plan-toggle' };
    default: {
      const unhandled: never = command;
      return unhandled;
    }
  }
}
