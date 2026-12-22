/**
 * Constraint: SkillsCallTheCliAsItIs (invariant, L3) — PDR-0004 / ADR-0005.
 *
 * Every CLI command written in a builtin skill names a domain and verb the
 * registry has, and only flags that verb's help documents in its args line or
 * flag rows (bin/cli/help/<domain>.mjs, itself held to the code by
 * cli-help-is-per-verb). A command is either `{{COCKPIT_CLI}} <domain> …` or a
 * call to a shell alias the same file defines as
 * `X() { {{COCKPIT_CLI}} <domain> "$@"; }` — at the start of a line, in
 * backticks, or after `$(`, `;`, `&&`, `|`.
 *
 * Why: skills are run by agents that copy their commands verbatim. When the CLI
 * changes, a skill naming a removed verb or flag keeps "working" as prose and
 * fails only at the moment an agent runs it — the CLI and the skills drifted
 * twice that way before any test tied them together. How a verb behaves (its
 * output, limits, paging) belongs in `<verb> --help`; a skill names the verb and
 * the flags that carry its own judgement.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ROOT, globalFlags, loadHelp, loadRegistry, verbFlags, type DomainHelp, type Registry } from './cliHarness';

const SKILLS = join(ROOT, 'skills');

let reg: Registry;
let help: Record<string, DomainHelp>;
beforeAll(async () => {
  reg = await loadRegistry();
  help = await loadHelp(reg);
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.md') ? [p] : [];
  });
}

/** Shell words of one command, up to where the command ends; quoted words come back as `'…'`. */
function words(rest: string): string[] {
  const end = rest.search(/\s(\||;|&&|#)|`|\)\s*$/);
  const cmd = end === -1 ? rest : rest.slice(0, end);
  return [...cmd.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map((m) => m[0]);
}

interface Call { where: string; domain: string; argv: string[] }

/** The CLI commands one skill file writes, direct and through its aliases. */
function callsIn(where: string, text: string): Call[] {
  const aliases = new Map<string, string>();
  for (const m of text.matchAll(/\b([A-Za-z_]\w*)\(\)\s*\{\s*\{\{COCKPIT_CLI\}\}\s+([a-z][a-z-]*)\s+"\$@"/g)) aliases.set(m[1], m[2]);
  const alias = aliases.size ? new RegExp(`(?:^|\`|\\$\\(|;|&&|\\|)\\s*(${[...aliases.keys()].join('|')})\\s+([a-z][a-z-]*)(.*)`, 'g') : null;
  const calls: Call[] = [];
  text.split('\n').forEach((ln, i) => {
    const at = `${where}:${i + 1}`;
    for (const m of ln.matchAll(/\{\{COCKPIT_CLI\}\}\s+([a-z][a-z-]*)(.*)/g)) {
      if (!m[2].trimStart().startsWith('"$@"')) calls.push({ where: at, domain: m[1], argv: words(m[2]) });
    }
    if (!alias) return;
    // Each match may hold further calls after it (`G a; G b`): scan the tail too.
    let rest = ln;
    for (let m = alias.exec(rest); m; alias.lastIndex = 0, rest = m[3], m = alias.exec(rest)) {
      calls.push({ where: at, domain: aliases.get(m[1])!, argv: [m[2], ...words(m[3])] });
    }
  });
  return calls;
}

const isWord = (w: string) => /^[a-z][a-z_-]*$/.test(w);

/** What is wrong with one call, or [] — and whether it named a verb (`checked`). */
function problemsOf(c: Call): { problems: string[]; checked: boolean } {
  if (reg.LOCAL_COMMANDS.some((x) => x.name === c.domain)) return { problems: [], checked: false };
  const d = reg.DOMAINS.find((x) => x.name === c.domain);
  if (!d) return { problems: [`${c.where}: no domain "${c.domain}"`], checked: false };
  const positional = c.argv.filter((w) => !w.startsWith('-'));
  const verbs = [...d.collection, ...d.instance].map((v) => v.verb);
  const verb = verbs.find((v) => positional.slice(0, 2).includes(v)) ?? (positional.length ? d.bareVerb : undefined);
  if (!verb) {
    const first = positional[0];
    // A bare `{{COCKPIT_CLI}} session` in prose names the domain, not a call.
    return { problems: first && isWord(first) ? [`${c.where}: ${c.domain} has no verb "${first}"`] : [], checked: false };
  }
  const documented = verbFlags(help[d.name]?.verbs[verb]);
  const globals = globalFlags(reg);
  const problems = c.argv
    .map((w) => w.match(/^--([a-z][a-z0-9-]*)/)?.[1])
    .filter((f): f is string => !!f && !globals.has(f) && !documented.has(f))
    .map((f) => `${c.where}: \`${c.domain} ${verb}\` has no --${f} (see ${c.domain} ${verb} --help)`);
  return { problems, checked: true };
}

describe('SkillsCallTheCliAsItIs', () => {
  it('every CLI command in a skill names a real verb and only flags its help documents', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const file of walk(SKILLS)) {
      for (const c of callsIn(relative(ROOT, file), readFileSync(file, 'utf8'))) {
        const r = problemsOf(c);
        problems.push(...r.problems);
        if (r.checked) checked++;
      }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(60);
  });

  it('catches what it claims to: a flag that is only a prefix, an alias call inline, a missing verb', () => {
    const text = [
      'S() { {{COCKPIT_CLI}} snapshot "$@"; }',
      'G() { {{COCKPIT_CLI}} codegraph "$@"; }',
      'Run `S mark "before"` then `G search Foo --include` and `G find Foo`.',
      'x=$(S diff --nope)',
      '{{COCKPIT_CLI}} secret "sudo password" --bogus',
    ].join('\n');
    const problems = callsIn('probe.md', text).flatMap((c) => problemsOf(c).problems);
    expect(problems).toEqual([
      'probe.md:3: `codegraph search` has no --include (see codegraph search --help)',
      'probe.md:3: codegraph has no verb "find"',
      'probe.md:4: `snapshot diff` has no --nope (see snapshot diff --help)',
      'probe.md:5: `secret ask` has no --bogus (see secret ask --help)',
    ]);
  });
});
