/**
 * Notes Cockpit adds to a model's context on its own: not output of the tool they sit
 * beside, not words of the user. They travel as their own `<system-reminder>` block so
 * the model can tell them apart (the system prompt says what the tag means), and the
 * chat leaves them out: the user did not run them and they are not the tool's output.
 */
const OPEN = '<system-reminder>';
const CLOSE = '</system-reminder>';

export const systemReminder = (text: string): string => `${OPEN}\n${text}\n${CLOSE}`;

/** Whether a text block is one whole reminder (as `systemReminder` builds it). */
export const isSystemReminder = (text: string): boolean => {
  const trimmed = text.trim();
  return trimmed.startsWith(OPEN) && trimmed.endsWith(CLOSE) && trimmed.indexOf(CLOSE) === trimmed.length - CLOSE.length;
};

/** A tool result's text as the chat shows it: its text blocks, reminders left out. */
export const displayedToolText = (content: ReadonlyArray<{ type: string; text?: string }>): string =>
  content.filter((block) => block.type === 'text' && !isSystemReminder(block.text ?? '')).map((block) => block.text ?? '').join('\n');
