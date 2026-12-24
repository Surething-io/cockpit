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
import { ROOT, commandWords as words, loadHelp, loadRegistry, problemsOf, type Call, type DomainHelp, type Registry } from './cliHarness';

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

describe('SkillsCallTheCliAsItIs', () => {
  it('every CLI command in a skill names a real verb and only flags its help documents', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const file of walk(SKILLS)) {
      for (const c of callsIn(relative(ROOT, file), readFileSync(file, 'utf8'))) {
        const r = problemsOf(c, reg, help);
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
    const problems = callsIn('probe.md', text).flatMap((c) => problemsOf(c, reg, help).problems);
    expect(problems).toEqual([
      'probe.md:3: `codegraph search` has no --include (see codegraph search --help)',
      'probe.md:3: codegraph has no verb "find"',
      'probe.md:4: `snapshot diff` has no --nope (see snapshot diff --help)',
      'probe.md:5: `secret ask` has no --bogus (see secret ask --help)',
    ]);
  });
});
