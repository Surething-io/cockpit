/** `session <id> show` and `project show <dir>`: put it in front of the user, and say where it went. */
import { EXIT, callJson, printJsonDoc } from './client.mjs';

export async function show(target, what, { json }) {
  const r = await callJson('/api/windows/show', { method: 'POST', body: target });
  if (json) printJsonDoc(r);
  else if (r.shown === null) process.stderr.write(`no Cockpit window is open and no browser could be started — open it here: ${r.link}\n`);
  else if (r.shown === 'browser') console.log(`opened in the browser  ${what}`);
  else {
    console.log(`shown  ${what}`);
    if (r.focused === false) process.stderr.write('# that window is not in front, and a page cannot raise itself: the user has to switch to it\n');
  }
  if (r.shown === null) process.exit(EXIT.EMPTY);
}
