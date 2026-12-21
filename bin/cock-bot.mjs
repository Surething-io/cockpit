/**
 * cockpit bot — the Bots registered with this Cockpit (PDR-0004).
 *
 *   cockpit bot list [--long] [--json]
 *
 * A Bot is addressed in a chat with `@name`; this lists the names, what each
 * is for and where its directory is — e.g. to check a new name for clashes.
 */
import { EXIT, callJson, failWith } from './cli/client.mjs';
import { emitList } from './cli/list.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const [verb] = args.filter((a) => !a.startsWith('-'));

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    process.stdout.write('Usage: cockpit bot list [--long] [--json]   Registered Bots, one line each: @name, what it is for (--long: and its directory)\n');
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (verb !== 'list') {
    process.stderr.write(`cockpit bot: unknown verb "${verb}"\n  see: cockpit bot --help\n`);
    process.exit(EXIT.USAGE);
  }
  const bots = (await callJson('/api/bots').catch((err) => failWith('cockpit bot', err))) ?? [];
  const rows = bots.map((b) => ({
    name: b.name, valid: b.valid, path: b.path,
    ...(b.valid ? { description: b.description } : { error: b.error }),
  }));
  emitList({
    key: 'bots', items: rows, noun: 'Bot', json, long: args.includes('--long'),
    breakdown: rows.some((b) => !b.valid) ? `${rows.filter((b) => !b.valid).length} invalid` : undefined,
    line: (b) => `@${b.name}${b.valid ? '' : '  (invalid)'}  ${b.valid ? b.description : b.error}`,
    detail: (b) => `@${b.name}${b.valid ? '' : '  (invalid)'}\n  ${b.valid ? b.description : b.error}\n  ${b.path}`,
  });
  if (!rows.length) process.exit(EXIT.EMPTY);
}

export const done = run();
