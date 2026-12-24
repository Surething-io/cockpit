/**
 * Constraint: WebsiteDocsMatchTheCli (invariant, L3) — PDR-0004.
 *
 * On the website's docs pages, in every language:
 *   ① each CLI command names a real domain and verb, and only flags that verb's help documents;
 *   ② the CLI reference has a section per domain that names every verb of it, and names every
 *      server command.
 * How a verb behaves is left to `<verb> --help`; the page says what each one is for.
 *
 * Why: the reference copied every flag by hand. When the CLI grew from 4 domains to 19, the
 * page kept saying the terminal was read-only and tests were indexed by default, for two
 * released versions, and nothing failed.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ROOT, commandWords, loadHelp, loadRegistry, problemsOf, type Call, type DomainHelp, type Registry } from './cliHarness';

const DOCS = join(ROOT, 'website/content/docs');
const LANGUAGES = ['en', 'zh'];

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

/** Commands in code blocks (at a line's start, after `$(`, `;`, `&&`, `|`) and in inline code. */
function callsIn(where: string, text: string): Call[] {
  const calls: Call[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((ln, i) => {
    const mark = /^\s*```(\w*)/.exec(ln);
    if (mark) { fence = fence === null ? mark[1] : null; return; }
    // Only shell blocks hold commands; a `text` block may be a grammar or a diagram.
    if (fence !== null && fence !== 'bash') return;
    const at = `${where}:${i + 1}`;
    const pattern = fence !== null
      ? /(?:^|\$\(|;|&&|\|)\s*cockpit(?:-dev)?\s+([a-z][a-z-]*)(?![\w/.])(.*)/g
      : /`cockpit(?:-dev)?\s+([a-z][a-z-]*)(?![\w/.])([^`]*)`/g;
    let rest = ln;
    for (let m = pattern.exec(rest); m; pattern.lastIndex = 0, m = pattern.exec(rest)) {
      calls.push({ where: at, domain: m[1], argv: commandWords(m[2].replace(/\\\|/g, '|')) });
      rest = fence !== null ? m[2] : rest.slice(m.index + m[0].length);
    }
  });
  return calls;
}

/** `cockpit browser qmmm`: an id on its own, not a verb. */
const isBareId = (c: Call) => c.argv.length === 1 && !!reg.DOMAINS.find((d) => d.name === c.domain)?.idPattern?.test(c.argv[0]);

describe('WebsiteDocsMatchTheCli', () => {
  it('① every CLI command in the docs is one the CLI accepts', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const file of walk(DOCS)) {
      for (const c of callsIn(relative(ROOT, file), readFileSync(file, 'utf8'))) {
        if (isBareId(c)) continue;
        const r = problemsOf(c, reg, help);
        problems.push(...r.problems);
        if (r.checked) checked++;
      }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(80);
  });

  it('② the CLI reference covers every domain, verb and server command', () => {
    const missing: string[] = [];
    for (const lang of LANGUAGES) {
      const page = readFileSync(join(DOCS, `reference/cli.${lang}.md`), 'utf8');
      const sections = new Map(page.split(/^## /m).slice(1).map((s) => [s.split('\n')[0].trim(), s]));
      for (const c of reg.LOCAL_COMMANDS) {
        if (c.name !== 'help' && !page.includes(`cockpit ${c.name}`)) missing.push(`${lang}: cockpit ${c.name}`);
      }
      for (const d of reg.DOMAINS) {
        const section = sections.get(`cockpit ${d.name}`);
        if (!section) { missing.push(`${lang}: no "## cockpit ${d.name}" section`); continue; }
        // Named in code: `verb`, `verb <arg>`, or as part of a command.
        const code = [...section.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)].map((m) => m[0]).join('\n');
        for (const v of [...d.collection, ...d.instance]) {
          if (!new RegExp(`(?<![\\w-])${v.verb}(?![\\w-])`).test(code)) missing.push(`${lang}: ${d.name} ${v.verb}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('catches what it claims to: a verb and a flag that do not exist, also inside $( )', () => {
    const text = ['Run `cockpit terminal follow` or `cockpit browser qmmm click --nope`.', '```bash', 'x=$(cockpit snapshot mark --bogus)', 'cockpit nothing here', '```'].join('\n');
    expect(callsIn('p.md', text).flatMap((c) => problemsOf(c, reg, help).problems)).toEqual([
      'p.md:1: terminal has no verb "follow"',
      'p.md:1: `browser click` has no --nope (see browser click --help)',
      'p.md:3: `snapshot mark` has no --bogus (see snapshot mark --help)',
      'p.md:4: no domain "nothing"',
    ]);
  });
});
