/**
 * Views of the command registry: `cockpit --help`, `cockpit --help --json` and
 * `cockpit guide`. Nothing here lists a command of its own — every name comes
 * from ./registry.mjs (constraints/cli-registry-single-source.test.ts).
 */
import { DOMAINS, EXIT_CODES, GLOBAL_OPTIONS, LOCAL_COMMANDS, OUTPUT_VERSION } from './registry.mjs';

const pad = (s, n) => (s.length >= n ? `${s}  ` : s.padEnd(n));

function verbUsage(d, verb, scope) {
  return scope === 'instance' ? `${d.name} <id> ${verb.verb}` : `${d.name} ${verb.verb}`;
}

/** `cockpit --help --json`: the registry, minus internals (handler modules, examples). */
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
      collection: d.collection.map(({ verb, summary, writes }) => ({ verb, summary, writes })),
      instance: d.instance.map(({ verb, summary, writes }) => ({ verb, summary, writes })),
    })),
    commands: LOCAL_COMMANDS,
    options: GLOBAL_OPTIONS,
    exitCodes: Object.fromEntries(EXIT_CODES),
  };
}

/** `cockpit --help`. */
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
  lines.push('');
  for (const d of DOMAINS) {
    lines.push(`${d.name} — ${d.summary}`);
    for (const verb of d.collection) lines.push(`  ${pad(verbUsage(d, verb, 'collection'), 30)}${verb.summary}`);
    for (const verb of d.instance) lines.push(`  ${pad(verbUsage(d, verb, 'instance'), 30)}${verb.summary}`);
    lines.push('');
  }
  lines.push('Options:');
  for (const o of GLOBAL_OPTIONS) lines.push(`  ${pad(o.flag, 30)}${o.summary}`);
  lines.push(`  ${pad('-v, --version', 30)}Show version`);
  lines.push(`  ${pad('-h, --help', 30)}Show this help (cockpit <domain> --help for one domain)`);
  lines.push('');
  lines.push(`Exit codes: ${EXIT_CODES.map(([c, s]) => `${c} ${s}`).join(' · ')}`);
  return lines.join('\n');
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
    '- `cockpit <domain> --help` (and `<verb> --help`) is the full reference: flags, output, examples.',
    '- `--json` prints one JSON document; its `version` field is the output version' +
      ` (now ${OUTPUT_VERSION}).`,
    '- Name yourself with `--as <name>` or `COCKPIT_CALLER=<name>`, so the user sees who did what.',
    '- No server running? The command starts one in the background and goes on.',
    '- Lists start with a `# N …` count (stderr), then one item per line on stdout. When that line',
    '  reads `# 1-50 of 312 … — rest: <command>`, run the command for the next page (`--json`:',
    '  `total`, `truncated`, `next.command`). Read Cockpit data through these commands, not',
    '  from files under the data directory.',
    '',
    '## Domains',
    '',
  ];
  for (const d of DOMAINS) {
    out.push(`### ${d.name}`, '', d.summary + (d.idPattern ? ` — ids look like \`${d.idPattern.source}\`` : ''), '');
    for (const verb of d.collection) out.push(`- \`cockpit ${verbUsage(d, verb, 'collection')}\` — ${verb.summary}`);
    for (const verb of d.instance) out.push(`- \`cockpit ${verbUsage(d, verb, 'instance')}\` — ${verb.summary}`);
    out.push('');
  }
  out.push('## Exit codes', '');
  for (const [c, s] of EXIT_CODES) out.push(`- \`${c}\` ${s}`);
  out.push('');
  return out.join('\n');
}
