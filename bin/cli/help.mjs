/**
 * Views of the command registry: `cockpit --help`, `cockpit <domain> --help`,
 * `cockpit <domain> [<id>] <verb> --help`, `--help --json` and `cockpit guide`.
 * Nothing here lists a command of its own — every name comes from
 * ./registry.mjs (constraints/cli-registry-single-source.test.ts); what a verb
 * takes and prints comes from ./help/<domain>.mjs, one entry per verb, and is
 * checked against the code (constraints/cli-help-is-per-verb.test.ts). Domain
 * modules never write help of their own: they call verbHelp / domainHelp.
 */
import { DOMAINS, EXIT_CODES, GLOBAL_OPTIONS, LOCAL_COMMANDS, OUTPUT_VERSION, TIERS, findDomain, recorded, tierOf } from './registry.mjs';
import * as browser from './help/browser.mjs';
import * as focus from './help/focus.mjs';
import * as overview from './help/overview.mjs';
import * as project from './help/project.mjs';
import * as session from './help/session.mjs';
import * as task from './help/task.mjs';
import * as snapshot from './help/snapshot.mjs';
import * as comment from './help/comment.mjs';
import * as activity from './help/activity.mjs';
import * as bot from './help/bot.mjs';
import * as skill from './help/skill.mjs';
import * as html from './help/html.mjs';
import * as model from './help/model.mjs';
import * as usage from './help/usage.mjs';
import * as terminal from './help/terminal.mjs';
import * as alias from './help/alias.mjs';
import * as connection from './help/connection.mjs';
import * as codegraph from './help/codegraph.mjs';
import * as secret from './help/secret.mjs';
import * as ask from './help/ask.mjs';

const HELP = { browser, overview, focus, project, session, task, snapshot, comment, activity, bot, skill, html, model, usage, terminal, alias, connection, codegraph, secret, ask };
/** The help data of one domain, for the flag check (./flags.mjs). */
export const helpData = (domainName) => HELP[domainName];

const DEFAULT_EXIT = 'Exit: 0 ok · 1 empty / declined · 2 usage / rejected · 3 server unreachable';

/** What the verb's own help says when it is not simply yours to run. */
const ASK_FIRST = {
  work: 'Unless the user asked for it, ask first (--confirm).',
  destroy: 'Cannot be undone: ask the user first, every time (--confirm).',
};

const pad = (s, n) => (s.length >= n ? `${s}  ` : s.padEnd(n));

function cliName() {
  return process.env.COCKPIT_ENV === 'dev' ? 'cockpit-dev' : 'cockpit';
}

/** The verb of `domain` named `name`, and whether it acts on one object. */
function lookup(d, name) {
  const coll = d.collection.find((x) => x.verb === name);
  if (coll) return { verb: coll, scope: 'collection' };
  const inst = d.instance.find((x) => x.verb === name);
  return inst ? { verb: inst, scope: 'instance' } : null;
}

function idWord(d, id) {
  return id ?? (d.idPattern?.source === '^[a-z]{4}$' ? '<id>' : `<${d.name}-id>`);
}

function usageOf(d, verb, scope, id, cli = cliName()) {
  const args = HELP[d.name]?.verbs[verb.verb]?.args ?? '';
  const head = scope === 'instance' ? `${d.name} ${idWord(d, id)} ${verb.verb}` : `${d.name} ${verb.verb}`;
  return `${cli} ${head}${args ? ` ${args}` : ''}`;
}

function flagRows(flags) {
  const width = Math.min(24, Math.max(0, ...flags.map(([f]) => f.length)) + 2);
  return flags.map(([f, desc]) => `  ${pad(f, width)}${desc}`.trimEnd());
}

/** One verb: usage, what it does, its flags, what it prints, examples (where one helps), exit codes. */
export function verbHelp(domainName, verbName, { id } = {}) {
  const d = findDomain(domainName);
  const found = d && lookup(d, verbName);
  if (!found) return domainHelp(domainName, { id });
  const { verb, scope } = found;
  const h = HELP[d.name].verbs[verb.verb];
  const dh = HELP[d.name];
  const cli = cliName();
  const out = [`Usage: ${usageOf(d, verb, scope, id)}`, '', verb.summary + (recorded(verb) ? ' — a change, listed in `cockpit activity list`' : '')];
  if (h.about?.length) out.push(...h.about);
  if (ASK_FIRST[tierOf(verb)]) out.push(ASK_FIRST[tierOf(verb)]);
  if (h.flags?.length) out.push('', 'Flags:', ...flagRows(h.flags));
  out.push('', `Output: ${h.output}`);
  // Examples are argv after `cockpit` (the domain may be left out); `$ …` is a
  // whole shell line. In both, every `<id>` becomes the id the caller named (or
  // this domain's id word) and every `cockpit` the CLI that is running, so a
  // chained second command is as runnable as the first. Only the help data's
  // own: the registry `probe` is for the constraints (stub ids, localhost:1).
  const fill = (s) => s
    .replace(/<id>/g, idWord(d, id))
    .replace(/(^|[\s($])cockpit (?=[a-z])/g, `$1${cli} `);
  const examples = (h.examples ?? []).map((e) => {
    if (e.startsWith('$ ')) return fill(e.slice(2));
    return fill(`cockpit ${e.startsWith(`${d.name} `) ? e : `${d.name} ${e}`}`);
  });
  if (examples.length) out.push('', 'Examples:', ...examples.map((e) => `  ${e}`));
  out.push('', h.exit ?? dh.exit ?? DEFAULT_EXIT);
  out.push(`More: ${cli} ${d.name} --help`);
  return out.join('\n');
}

/** One domain: every verb with its summary, the domain's notes, exit codes. */
export function domainHelp(domainName, { id } = {}) {
  const d = findDomain(domainName);
  const dh = HELP[d.name] ?? {};
  const cli = cliName();
  const out = [`Usage: ${cli} ${d.name} <verb> [args]` + (d.instance.length ? `  ·  ${cli} ${d.name} ${idWord(d, id)} <verb> [args]` : ''), '', d.summary, ''];
  const rows = [
    ...d.collection.map((verb) => [`${d.name} ${verb.verb}`, verb.summary]),
    ...d.instance.map((verb) => [`${d.name} ${idWord(d, id)} ${verb.verb}`, verb.summary]),
  ];
  const width = Math.min(30, Math.max(...rows.map(([u]) => u.length)) + 2);
  out.push(...rows.map(([u, s]) => `  ${pad(u, width)}${s}`));
  if (dh.notes?.length) out.push('', ...dh.notes);
  out.push('', `${cli} ${d.name} <verb> --help: one verb's flags, output, exit codes (and examples where one helps).`);
  out.push('Every command: --json (one JSON document) · --as NAME (who you are, on the board) · --help');
  out.push(dh.exit ?? DEFAULT_EXIT);
  return out.join('\n');
}

/** `cockpit --help --json`: the registry, minus internals (handler modules, probes). */
export function helpJson(version) {
  return {
    version: OUTPUT_VERSION,
    cockpit: version,
    grammar: [
      'cockpit <domain> <collection-verb> [args]',
      'cockpit <domain> <id> <instance-verb> [args]',
    ],
    domains: DOMAINS.map((d) => ({
      name: d.name,
      summary: d.summary,
      idPattern: d.idPattern ? d.idPattern.source : null,
      collection: d.collection.map((verb) => verbJson(d, verb)),
      instance: d.instance.map((verb) => verbJson(d, verb)),
    })),
    commands: LOCAL_COMMANDS,
    options: GLOBAL_OPTIONS,
    exitCodes: Object.fromEntries(EXIT_CODES),
  };
}

function verbJson(d, v) {
  const { verb, summary, writes } = v;
  const h = HELP[d.name]?.verbs[verb] ?? {};
  return {
    verb, summary, writes, tier: tierOf(v),
    args: h.args ?? '',
    flags: (h.flags ?? []).filter(([f]) => f).map(([flag, description]) => ({ flag, description })),
    output: h.output ?? null,
  };
}

/** Words as indented lines of at most `width` columns. */
function wrap(words, indent, width) {
  const lines = [];
  let line = '';
  for (const w of words) {
    if (line && indent + line.length + 1 + w.length > width) { lines.push(' '.repeat(indent) + line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(' '.repeat(indent) + line);
  return lines;
}

/** `cockpit --help`: the domains and their verb names; the details are a --help away. */
export function helpText(version) {
  const lines = [
    `Cockpit v${version} - One seat. One AI. Everything under control.`,
    '',
    'Usage: cockpit [path] [options]',
    '       cockpit <domain> <verb> [args]',
    '       cockpit <domain> <id> <verb> [args]',
    '',
    'Server:',
    `  ${pad('cockpit', 30)}Start in the foreground, open the last project`,
    `  ${pad('cockpit .  |  cockpit <path>', 30)}Start, open that directory`,
  ];
  for (const c of LOCAL_COMMANDS) lines.push(`  ${pad(c.name, 30)}${c.summary}`);
  lines.push('', 'Domains (cockpit <domain> --help lists its verbs, <verb> --help explains one):', '');
  for (const d of DOMAINS) {
    lines.push(`  ${pad(d.name, 12)}${d.summary}`);
    const verbs = [...d.collection.map((x) => x.verb), ...(d.instance.length ? [`${idWord(d)}:`] : []), ...d.instance.map((x) => x.verb)];
    lines.push(...wrap(verbs, 14, 96));
  }
  lines.push('');
  lines.push('Options:');
  for (const o of GLOBAL_OPTIONS) lines.push(`  ${pad(o.flag, 30)}${o.summary}`);
  lines.push(`  ${pad('-v, --version', 30)}Show version`);
  lines.push(`  ${pad('-h, --help', 30)}Show this help (cockpit <domain> [<verb>] --help for one domain or verb)`);
  lines.push('');
  lines.push(`Exit codes: ${EXIT_CODES.map(([c, s]) => `${c} ${s}`).join(' · ')}`);
  return lines.join('\n');
}

/** The verbs of the tiers that are few enough to name. */
function tierVerbs(tier) {
  if (tier !== 'work' && tier !== 'destroy') return '';
  const names = DOMAINS.flatMap((d) => [...d.collection, ...d.instance].filter((x) => tierOf(x) === tier).map((x) => `${d.name} ${x.verb}`));
  return `: ${names.join(', ')}`;
}

/** `cockpit guide`: how an agent — any agent — uses Cockpit through this CLI. */
export function guideText(version) {
  const out = [
    `# Using Cockpit from an agent (cockpit v${version})`,
    '',
    'Cockpit is a local resource hub and board: a code graph of your projects, past agent',
    'sessions, project snapshots, a real Chrome with your logins, long-running terminals and',
    'more. Any agent reaches all of it through the `cockpit` command — a thin client of the',
    'Cockpit server on this machine. Whatever you change shows up on the board, so the user',
    'can come back to it later.',
    '',
    '## Grammar',
    '',
    '```',
    'cockpit <domain> <verb> [args]         act on a domain   (e.g. cockpit codegraph search Foo)',
    'cockpit <domain> <id> <verb> [args]    act on one object (e.g. cockpit browser abcd snapshot)',
    '```',
    '',
    '- `cockpit <domain> <verb> --help` explains one verb: flags, output, exit codes, examples where one helps (`cockpit <domain> --help` lists the verbs).',
    '- `--json` prints one JSON document; its `version` field is the output version' +
      ` (now ${OUTPUT_VERSION}).`,
    '- Name yourself with `--as <name>` or `COCKPIT_CALLER=<name>`, so the user sees who did what.',
    '- No server running? The command starts one in the background and goes on.',
    '- Lists start with a `# N …` count (stderr), then one item per line on stdout. When that line',
    '  reads `# 1-50 of 312 … — rest: <command>`, run the command for the next page (`--json`:',
    '  `total`, `truncated`, `next.command`). Read Cockpit data through these commands, not',
    '  from files under the data directory.',
    '',
    '## Before you act',
    '',
    'What is yours to do, and what to ask about first. `--confirm` on any command shows the user',
    'that exact command and runs it only if they approve (exit 1: they did not, nothing ran).',
    '`cockpit ask "<question>"` asks anything else. Both wait up to 10 minutes.',
    '',
    ...TIERS.map(([tier, rule]) => `- **${tier}** — ${rule}${tierVerbs(tier)}`),
    '',
    '## Domains',
    '',
  ];
  for (const d of DOMAINS) {
    out.push(`### ${d.name}`, '', d.summary + (d.idPattern ? ` — ids look like \`${d.idPattern.source}\`` : ''), '');
    for (const verb of d.collection) out.push(`- \`${usageOf(d, verb, 'collection', undefined, 'cockpit')}\` — ${verb.summary}`);
    for (const verb of d.instance) out.push(`- \`${usageOf(d, verb, 'instance', undefined, 'cockpit')}\` — ${verb.summary}`);
    out.push('');
  }
  out.push('## Exit codes', '');
  for (const [c, s] of EXIT_CODES) out.push(`- \`${c}\` ${s}`);
  out.push('');
  return out.join('\n');
}
