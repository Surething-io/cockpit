/**
 * The agent's manual of Cockpit (PDR-0004): one text, `skills/cc/SKILL.md`, read
 * by an agent inside Cockpit as `/cc` and by any other agent as `cockpit guide`.
 *
 * The text says what the parts are and how to reach a goal with them. What must
 * follow the registry is not written there but filled in here, so a new domain
 * or a new verb to ask about reaches both readers at once:
 *   {{COCKPIT_DOMAINS}}        one line per domain
 *   {{COCKPIT_WORK_VERBS}}     verbs that need the user to have asked
 *   {{COCKPIT_DESTROY_VERBS}}  verbs to ask about every time
 *   {{COCKPIT_CLI}}            how this reader calls the CLI
 *
 * Lines between `<!-- only: inside -->` (or `outside`) and `<!-- /only -->` are
 * for one reader: inside is an agent run Cockpit started, outside any other.
 *
 * No fs here: the server bundles this module (slashCommands.ts), the CLI reads
 * the file itself.
 */
import { DOMAINS, tierOf } from './registry.mjs';

/** `browser reset`, `task rm`, … — every verb of one tier. */
export function tierVerbs(tier) {
  return DOMAINS.flatMap((d) => [...d.collection, ...d.instance].filter((v) => tierOf(v) === tier).map((v) => `${d.name} ${v.verb}`));
}

const code = (words) => words.map((w) => `\`${w}\``).join(', ');

/**
 * Fill one text for its reader. Text with none of the marks comes back as it was
 * (but for CRLF, which a Windows checkout has), so every builtin skill goes through here.
 * @param {string} text
 * @param {{ cli: string, inside: boolean }} reader
 * @returns {string}
 */
export function renderManual(text, { cli, inside }) {
  const reader = inside ? 'inside' : 'outside';
  return text
    .replaceAll('\r\n', '\n')
    .replace(/^<!-- only: (inside|outside) -->\n([\s\S]*?)^<!-- \/only -->\n/gm, (_, who, body) => (who === reader ? body : ''))
    .replaceAll('{{COCKPIT_DOMAINS}}', () => DOMAINS.map((d) => `- \`${d.name}\` — ${d.summary}`).join('\n'))
    .replaceAll('{{COCKPIT_WORK_VERBS}}', () => code(tierVerbs('work')))
    .replaceAll('{{COCKPIT_DESTROY_VERBS}}', () => code(tierVerbs('destroy')))
    .replaceAll('{{COCKPIT_CLI}}', () => cli);
}

/** `cockpit guide`: the manual without its skill frontmatter, for an agent outside Cockpit. */
export function guideText(skillSource, { version, cli }) {
  const body = skillSource.replaceAll('\r\n', '\n').replace(/^---\n[\s\S]*?\n---\n+/, '');
  return `# Using Cockpit from an agent (cockpit v${version})\n\n${renderManual(body, { cli, inside: false })}`;
}
