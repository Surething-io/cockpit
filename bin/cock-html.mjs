/**
 * cockpit html — the HTML apps in this Cockpit's apps panel (PDR-0004).
 *
 *   cockpit html list [--long] [--json]
 *   cockpit html add <file.html>
 *   cockpit html rm <name|path>
 *
 * An app is one local .html file; to run it: `cockpit browser open <file>`.
 */
import { EXIT, callJson, failWith } from './cli/client.mjs';
import { addRegistered, removeRegistered } from './cli/registered.mjs';
import { emitList } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const [verb, ...rest] = args.filter((a) => !a.startsWith('-'));
const fail = (err) => failWith('cockpit html', err);

async function list() {
  const data = await callJson('/api/html-apps').catch(fail);
  const rows = (Array.isArray(data) ? data : []).map((a) => ({
    name: a.name, title: a.title, description: a.description, path: a.path, valid: a.valid, builtin: !!a.builtin,
  }));
  const tag = (a) => `${a.builtin ? '  (builtin)' : ''}${a.valid === false ? '  (invalid)' : ''}`;
  const says = (a) => [a.title, a.description].filter(Boolean).join(' — ');
  const listed = emitList({
    key: 'apps', items: rows, noun: 'app', json, long: args.includes('--long'),
    line: (a) => `${a.name}${tag(a)}  ${says(a)}`,
    detail: (a) => `${a.name}${tag(a)}\n  ${says(a)}\n  ${a.path}`,
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    process.stdout.write(`${domainHelp('html')}\n`);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  const target = { domain: 'html', endpoint: '/api/html-apps', words: rest, json, label: (a) => a.name };
  if (verb === 'list') return list();
  if (verb === 'add') return addRegistered({ ...target, what: 'the .html file' }).catch(fail);
  if (verb === 'rm') return removeRegistered({ ...target, what: "the app's name or path" }).catch(fail);
  process.stderr.write(`cockpit html: unknown verb "${verb}"\n  see: cockpit html --help\n`);
  process.exit(EXIT.USAGE);
}

export const done = run();
