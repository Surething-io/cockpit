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
import { given } from './cli/flags.mjs';

const { words, flags, all } = given('ask');
if (words[0] === findDomain('ask').bareVerb) words.shift();
const json = !!flags.json;

function usage(message) {
  process.stderr.write(`cockpit ask: ${message}\n  see: cockpit ask --help\n`);
  process.exit(EXIT.USAGE);
}

const { detail } = flags;
const options = all.option ?? [];
for (const name of ['option', 'detail']) if (all[name]?.some((value) => !value.trim())) usage(`--${name} needs a value`);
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
