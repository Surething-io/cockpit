/**
 * Constraint: CliGuideIsTheCcManual (invariant, L3) — PDR-0004.
 *
 * An agent inside Cockpit (`/cc`) and one outside it (`cockpit guide`) read one
 * manual, `skills/cc/SKILL.md`:
 *   - apart from the parts marked for one reader, and how each calls the CLI,
 *     the two texts are the same;
 *   - neither shows a placeholder or a reader mark;
 *   - both name every domain, every verb that needs the user to have asked and
 *     every verb to ask about each time, taken from the registry.
 *
 * Why: they were two texts. The skill's hand-kept domain list missed `alias`,
 * and an outside agent got a list of commands with none of the skill's advice.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROOT, cleanupAll, loadRegistry, runCli, type Registry } from './cliHarness';

const ONLY = /^<!-- only: (inside|outside) -->\n([\s\S]*?)^<!-- \/only -->\n/gm;
const home = mkdtempSync(join(tmpdir(), 'cockpit-manual-'));
let reg: Registry & { tierOf(v: unknown): string };
let source: string;
let inside: string;
let outside: string;

beforeAll(async () => {
  reg = (await loadRegistry()) as typeof reg;
  source = readFileSync(join(ROOT, 'skills/cc/SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
  // What /cc really hands over: the file the dispatcher writes.
  vi.stubEnv('COCKPIT_HOME', home);
  vi.stubEnv('COCKPIT_ROOT', ROOT);
  vi.stubEnv('COCKPIT_CLI', '');
  vi.stubEnv('COCKPIT_ENV', '');
  vi.resetModules();
  const { resolveCommandPrompt } = await import('../packages/feature/agent/src/server/lib/slashCommands');
  resolveCommandPrompt('/cc hi');
  inside = readFileSync(join(home, 'skills', 'cc', 'SKILL.md'), 'utf8');
  const r = await runCli(['guide'], { port: 1 });
  expect(r.code, r.stderr).toBe(0);
  outside = r.stdout;
});
afterAll(() => {
  vi.unstubAllEnvs();
  cleanupAll();
  rmSync(home, { recursive: true, force: true });
});

/** The text without its head (frontmatter or title) and one reader's own parts. */
const shared = (text: string, reader: string) => {
  let t = text.replace(/^---\n[\s\S]*?\n---\n+/, '').replace(/^# Using Cockpit.*\n+/, '');
  for (const m of source.matchAll(ONLY)) {
    if (m[1] !== reader) continue;
    const own = m[2].replaceAll('{{COCKPIT_CLI}}', 'cockpit');
    expect(t).toContain(own);
    t = t.replace(own, () => '');
  }
  return t.trim();
};

describe('CliGuideIsTheCcManual', () => {
  it('both readers get the same manual, but for the parts marked for one', () => {
    expect([...source.matchAll(ONLY)].map((m) => m[1]).sort()).toContain('outside');
    expect(shared(outside, 'outside')).toBe(shared(inside, 'inside'));
  });

  it('nothing unfilled reaches a reader', () => {
    for (const text of [inside, outside]) {
      expect(text).not.toContain('{{');
      expect(text).not.toMatch(/<!-- \/?only/);
    }
    expect(outside).not.toMatch(/^name: cc$/m);
  });

  it('a Windows checkout, with CRLF, reads the same', async () => {
    const { renderManual, guideText } = await import('../bin/cli/manual.mjs');
    const crlf = source.replaceAll('\n', '\r\n');
    for (const reader of [{ cli: 'cockpit', inside: true }, { cli: 'cockpit', inside: false }]) {
      expect(renderManual(crlf, reader)).toBe(renderManual(source, reader));
    }
    const as = { version: '1.0.0', cli: 'cockpit' };
    expect(guideText(crlf, as)).toBe(guideText(source, as));
  });

  it('names every domain and every verb to ask about', () => {
    const want = reg.DOMAINS.flatMap((d) => [
      `- \`${d.name}\` — `,
      ...[...d.collection, ...d.instance].filter((v) => ['work', 'destroy'].includes(reg.tierOf(v))).map((v) => `\`${d.name} ${v.verb}\``),
    ]);
    for (const text of [inside, outside]) expect(want.filter((w) => !text.includes(w))).toEqual([]);
  });

  it('an unknown option is refused, not ignored', async () => {
    expect((await runCli(['guide', '--ful'], { port: 1 })).code).toBe(2);
  });
});
