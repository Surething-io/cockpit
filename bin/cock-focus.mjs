/**
 * cockpit focus — where the user is in Cockpit right now, or was last (PDR-0004).
 *
 *   cockpit focus [--json]          (the same as `cockpit focus get`)
 */
import { EXIT, callJson, failWith, printJsonDoc } from './cli/client.mjs';
import { oneLine } from './cli/list.mjs';

const args = process.argv.slice(2);
const words = args.filter((a) => !a.startsWith('-'));

async function run() {
  if (words.length > 1 || (words.length === 1 && words[0] !== 'get')) {
    process.stderr.write(`cockpit focus: takes no words (got "${words.join(' ')}")\n  see: cockpit focus --help\n`);
    process.exit(EXIT.USAGE);
  }
  const data = await callJson('/api/windows/focus').catch((err) => failWith('cockpit focus', err));
  const f = data?.focus ?? null;
  if (args.includes('--json')) printJsonDoc({ focus: f });
  else if (!f) process.stderr.write('# no Cockpit window is open on a desktop\n');
  else {
    console.log(`project  ${f.cwd}`);
    console.log(`session  ${f.sessionId ? `${f.sessionId}  ${oneLine(f.title || '(untitled)')}` : '- (a blank chat)'}`);
    console.log(`panel    ${f.view ?? 'unknown'}`);
    console.log(`window   ${f.focused ? 'in front' : `not in front${f.leftAt ? `, left ${new Date(f.leftAt).toISOString().replace('T', ' ').slice(0, 16)} UTC` : ''}`}`);
    console.log(`link     ${f.link}`);
  }
  if (!f) process.exit(EXIT.EMPTY);
}

export const done = run();
