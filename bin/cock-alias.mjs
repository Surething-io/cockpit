/** Global Console aliases: use the same read / replace API as AliasManager. */
import { EXIT, callJson, failWith, printJsonDoc } from './cli/client.mjs';
import { given } from './cli/flags.mjs';
import { domainHelp } from './cli/help.mjs';
import { emitList, oneLine } from './cli/list.mjs';

const { words: [verb, ...args], flags } = given('alias');
const endpoint = '/api/terminal/aliases';

function usage(message) {
  process.stderr.write(`cockpit alias: ${message}\n  see: cockpit alias --help\n`);
  process.exit(EXIT.USAGE);
}

async function run() {
  if (flags.help || !verb) {
    process.stdout.write(`${domainHelp('alias')}\n`);
    process.exit(flags.help ? EXIT.OK : EXIT.USAGE);
  }
  if (!['list', 'add', 'set', 'rm'].includes(verb)) usage(`unknown verb "${verb}"`);
  const expected = verb === 'list' ? 0 : verb === 'rm' ? 1 : 2;
  if (args.length !== expected) usage(`${verb} needs ${expected === 0 ? 'no arguments' : expected === 1 ? 'one name' : "a name and one quoted command string"}`);
  const [name, command] = args;
  if (name !== undefined && (!name || /[\s\0]/.test(name))) usage('name must be one nonempty word without whitespace or NUL');
  if (expected === 2 && (!command.trim() || command.includes('\0'))) usage('command must be nonempty and contain no NUL');

  const data = await callJson(endpoint);
  const aliases = data?.aliases;
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases) || Object.values(aliases).some((v) => typeof v !== 'string')) {
    throw new Error('Invalid aliases response; nothing was changed');
  }
  if (verb === 'list') {
    const listed = emitList({
      key: 'aliases', items: Object.entries(aliases).map(([name, command]) => ({ name, command })),
      noun: ['alias', 'aliases'], json: !!flags.json,
      line: (row) => `${oneLine(row.name)}\t${oneLine(row.command)}`,
    });
    if (!listed) process.exit(EXIT.EMPTY);
    return;
  }
  const exists = Object.hasOwn(aliases, name);
  if (verb === 'add' && exists) usage(`alias "${name}" already exists; use set to replace it`);
  if (verb !== 'add' && !exists) usage(`alias "${name}" does not exist; use add to create it`);
  const previous = aliases[name];
  const updated = { ...aliases, [name]: command };
  if (verb === 'rm') delete updated[name];
  const result = await callJson(endpoint, { method: 'POST', body: { aliases: updated } });
  const change = { ...result, name, ...(verb !== 'rm' ? { command } : {}), ...(exists ? { previous } : {}) };
  if (flags.json) printJsonDoc(change);
  else console.log(`${verb === 'rm' ? 'removed' : verb === 'add' ? 'added' : 'updated'}  ${oneLine(name)}${verb === 'rm' ? '' : `\t${oneLine(command)}`}`);
}

export const done = run().catch((err) => failWith('cockpit alias', err));
