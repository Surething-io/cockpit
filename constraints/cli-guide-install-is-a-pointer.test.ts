/**
 * Constraint: CliGuideInstallIsAPointer (invariant, L3) — PDR-0004.
 *
 * `cockpit guide --install` adds a `cockpit` skill to agents outside Cockpit
 * (`~/.claude/skills/`, `~/.codex/skills/`). It writes into the user's agent
 * setup, so it must be a guest there:
 *   - the skill points at `cockpit guide` — it is not a copy of the guide,
 *     which is generated per version and would go stale;
 *   - its description, the only part an agent keeps in context, names the
 *     moments to use it (above all: a secret is asked through Cockpit);
 *   - running it again changes nothing; uninstall leaves no trace;
 *   - a same-name skill it did not write is never overwritten or removed;
 *   - with no agent named it only touches agents that are installed — it never
 *     creates `~/.codex` for a Claude user — and it writes no CLAUDE.md /
 *     AGENTS.md at all.
 *
 * Runs the real CLI with HOME pointed at a throwaway directory.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupAll, runCli } from './cliHarness';

const dirs: string[] = [];
afterAll(() => {
  cleanupAll();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cockpit-guide-'));
  dirs.push(d);
  return d;
};
const guide = (home: string, ...args: string[]) =>
  runCli(['guide', ...args], { port: 1, env: { HOME: home, USERPROFILE: home } });

/** Every file under `dir`, relative, sorted. */
const tree = (dir: string, prefix = ''): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tree(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]).sort();

describe('CliGuideInstallIsAPointer', () => {
  it('installs a pointer skill for the installed agent only, idempotently, and uninstalls without a trace', async () => {
    const home = tmp();
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# mine\n');
    const before = tree(home);

    expect((await guide(home, '--install')).code).toBe(0);
    const file = join(home, '.claude', 'skills', 'cockpit', 'SKILL.md');
    const skill = readFileSync(file, 'utf8');
    const description = /^description:([\s\S]*?)^---$/m.exec(skill)?.[1] ?? '';
    expect(skill).toMatch(/^---\nname: cockpit\n/);
    expect(description).toMatch(/secret/);
    expect(skill).toContain('cockpit guide');
    // A pointer, not the guide: no domain reference is copied in.
    expect(skill).not.toContain('## Domains');
    expect(skill.length).toBeLessThan(2000);
    // Nothing else was touched: no codex dir, no instruction file edited.
    expect(tree(home)).toEqual([...before, '.claude/skills/cockpit/SKILL.md'].sort());
    expect(readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8')).toBe('# mine\n');

    const again = await guide(home, '--install');
    expect(again.stdout).toMatch(/^unchanged/m);
    expect(readFileSync(file, 'utf8')).toBe(skill);

    expect((await guide(home, '--uninstall')).code).toBe(0);
    expect(tree(home)).toEqual(before);
    expect(existsSync(join(home, '.claude', 'skills', 'cockpit'))).toBe(false);
  }, 60_000);

  it('never overwrites or removes a same-name skill it did not write', async () => {
    const home = tmp();
    const theirs = join(home, '.codex', 'skills', 'cockpit', 'SKILL.md');
    mkdirSync(join(theirs, '..'), { recursive: true });
    writeFileSync(theirs, '---\nname: cockpit\ndescription: my own\n---\n');
    expect((await guide(home, '--install', '--for', 'codex')).code).toBe(1);
    expect((await guide(home, '--uninstall', '--for', 'codex')).code).toBe(1);
    expect(readFileSync(theirs, 'utf8')).toBe('---\nname: cockpit\ndescription: my own\n---\n');
  }, 60_000);

  it('--for picks the agent; nothing installed or an unknown agent is said so', async () => {
    const home = tmp();
    expect((await guide(home, '--install')).code).toBe(1);
    expect((await guide(home, '--install', '--for', 'nope')).code).toBe(2);
    expect((await guide(home, '--install', '--dir', home)).code).toBe(2);
    expect((await guide(home, '--install', '--for', 'codex')).code).toBe(0);
    expect(existsSync(join(home, '.codex', 'skills', 'cockpit', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  }, 60_000);
});
