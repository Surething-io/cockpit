/**
 * cockpit skill — the skills this Cockpit offers (PDR-0004): the builtin slash
 * commands it ships and the skills the user registered.
 *
 *   cockpit skill list [--long] [--json]
 *   cockpit skill add <dir|SKILL.md>
 *   cockpit skill rm <name|path>
 */
import { EXIT, callJson, failWith } from './cli/client.mjs';
import { addRegistered, removeRegistered } from './cli/registered.mjs';
import { countBy, emitList, oneLine } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const [verb, ...rest] = args.filter((a) => !a.startsWith('-'));
const fail = (err) => failWith('cockpit skill', err);

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    process.stdout.write(`${domainHelp('skill')}\n`);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  const target = { domain: 'skill', endpoint: '/api/skills', words: rest, json, label: (s) => `/${String(s.name).replace(/^\//, '')}` };
  if (verb === 'add') return addRegistered({ ...target, what: 'its directory or its SKILL.md' }).catch(fail);
  if (verb === 'rm') return removeRegistered({ ...target, what: "the skill's name or path" }).catch(fail);
  if (verb !== 'list') {
    process.stderr.write(`cockpit skill: unknown verb "${verb}"\n  see: cockpit skill --help\n`);
    process.exit(EXIT.USAGE);
  }
  const [builtin, registered] = await Promise.all([
    callJson('/api/skills/builtin').catch(fail),
    callJson('/api/skills').catch(fail),
  ]);
  const rows = [
    ...(Array.isArray(builtin) ? builtin : []).map((s) => ({ name: s.name, source: 'builtin', description: s.description ?? '' })),
    ...(Array.isArray(registered) ? registered : []).map((s) => ({
      name: s.name, source: 'registered', description: s.description ?? '', path: s.path, valid: s.valid,
    })),
  ];
  const tag = (s) => `(${s.source}${s.valid === false ? ', invalid' : ''})`;
  emitList({
    key: 'skills', items: rows, noun: 'skill', json, long: args.includes('--long'),
    breakdown: countBy(rows, (s) => s.source),
    line: (s) => `/${String(s.name).replace(/^\//, '')}  ${tag(s)}  ${oneLine(s.description.split('\n')[0]).slice(0, 120)}`,
    detail: (s) => [
      `/${String(s.name).replace(/^\//, '')}  ${tag(s)}`,
      ...(s.description ? [`  ${s.description.split('\n')[0]}`] : []),
      ...(s.path ? [`  ${s.path}`] : []),
    ].join('\n'),
  });
  if (!rows.length) process.exit(EXIT.EMPTY);
}

export const done = run();
