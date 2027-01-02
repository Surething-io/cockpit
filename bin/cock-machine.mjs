/**
 * cockpit machine — the user's other computers, for `--on NAME` (PDR-0016).
 *
 *   cockpit machine list [--json]
 */
import { EXIT, callJson, failWith } from './cli/client.mjs';
import { emitList, oneLine } from './cli/list.mjs';
import { given } from './cli/flags.mjs';

const { words, flags } = given('machine');

async function run() {
  if (words.length !== 1 || words[0] !== 'list') {
    process.stderr.write('cockpit machine: only `machine list`\n  see: cockpit machine --help\n');
    process.exit(EXIT.USAGE);
  }
  const data = await callJson('/api/machines').catch((err) => failWith('cockpit machine', err));
  const machines = data?.machines ?? [];
  const listed = emitList({
    key: 'machines', items: machines, noun: 'computer', json: !!flags.json,
    line: (m) => [m.on, oneLine(m.name), m.address, m.online ? 'online' : 'offline', m.allowed ? 'allowed' : ''].filter(Boolean).join('  '),
  });
  if (!listed) {
    if (!flags.json) process.stderr.write('# the user adds computers in the OpenCockpit desktop app\n');
    process.exit(EXIT.EMPTY);
  }
}

export const done = run();
