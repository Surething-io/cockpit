import { onWords } from './client.mjs';

/** How a message sent into a session stands: shared by `session <id> send` and `comment send`. */

/** `queued (#2)`, or null when it went in at once. */
export function queuedNote(queued) {
  if (!queued) return null;
  const place = queued.position > 0 ? `queued (#${queued.position})` : 'queued';
  return queued.paused ? `${place}; the queue is paused (${queued.paused}) until the user resumes it` : `${place}: it runs when the turns before it are done`;
}

/** The command that waits for the answer to it. */
export const waitCommand = (r) => `${['cockpit', ...onWords()].join(' ')} session ${r.sessionId} wait${r.inputId ? ` --input ${r.inputId}` : ''}`;
