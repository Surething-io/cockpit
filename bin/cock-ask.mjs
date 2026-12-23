/**
 * cockpit ask — put a question to the user and wait for the answer (PDR-0004).
 *
 *   cockpit ask "<question>" [--option A --option B …] [--detail TEXT]
 *
 * The card shows in the chat of the agent run that asks, or on the board when
 * there is none (as `cockpit secret`). Exit codes: 0 answered · 1 declined /
 * expired / run ended · 2 usage · 3 server unreachable
 */
import { EXIT, failWith, printJsonDoc } from './cli/client.mjs';
import { askUser } from './cli/ask.mjs';
import { findDomain } from './cli/registry.mjs';

const args = process.argv.slice(2);
if (args[0] === findDomain('ask').bareVerb) args.shift();

function usage(message) {
  process.stderr.write(`cockpit ask: ${message}\n  see: cockpit ask --help\n`);
  process.exit(EXIT.USAGE);
}

const words = [];
const options = [];
let detail;
let json = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') { json = true; continue; }
  if (a === '--option' || a === '--detail') {
    const value = args[++i];
    if (!value?.trim()) usage(`${a} needs a value`);
    if (a === '--option') options.push(value); else detail = value;
    continue;
  }
  if (a.startsWith('--')) usage(`unknown flag ${a}`);
  words.push(a);
}
const prompt = words.join(' ').trim();
if (!prompt) usage('what is the question?');

async function run() {
  const { value, outcome } = await askUser({ prompt, options, detail }, 'cockpit ask').catch((err) => failWith('cockpit ask', err));
  if (json) printJsonDoc({ answer: value, outcome });
  else if (value !== null) process.stdout.write(`${value}\n`);
  if (value === null) {
    process.stderr.write(`cockpit ask: no answer (${outcome}).\n`);
    process.exit(EXIT.EMPTY);
  }
}

export const done = run();
