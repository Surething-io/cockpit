/**
 * Constraint: CliUnknownWordIsAnError (invariant, property over words, L3).
 *
 * `cockpit <word>` where <word> is neither a command (bin/cli/registry.mjs) nor
 * something that reads as a path — no `/` or `\`, no leading `.` or `~`, not
 * an existing directory — exits 2 with "unknown command", and has no side
 * effect: no directory created, no server probed, started or opened.
 * Something that does read as a path keeps opening (and creating) a project.
 *
 * Why: the old default read any unknown word as a project directory, created
 * it and started or opened a server. Every mismatch between a skill and the CLI
 * that runs it (an older `cockpit-dev` on PATH given `session …`), and every
 * typo (`cockpit sesion wait`), ended there: a stray directory and a server
 * start, where a one-line error was wanted.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENTRY, callerEnv, cleanupAll, homeFor, loadRegistry, startStub } from './cliHarness';
import { spawnSync } from 'child_process';

let names: Set<string>;
let port: number;
let hits: { url: string }[];
beforeAll(async () => {
  const reg = await loadRegistry() as unknown as { commandNames: () => Set<string> };
  names = reg.commandNames();
  ({ port, hits } = await startStub());
});
afterAll(cleanupAll);

/** Deterministic pseudo-random lowercase words (a fixed seed keeps failures reproducible). */
function words(count: number, seed = 20261221): string[] {
  let x = seed;
  const next = () => { x = (x * 1103515245 + 12345) % 2147483648; return x; };
  const out: string[] = [];
  while (out.length < count) {
    const len = 3 + (next() % 8);
    let w = '';
    for (let i = 0; i < len; i++) w += String.fromCharCode(97 + (next() % 26));
    out.push(w);
  }
  return out;
}

function run(argv: string[], cwd: string) {
  return spawnSync(process.execPath, [ENTRY, ...argv], {
    cwd,
    env: callerEnv({ COCKPIT_HOME: homeFor(port), PORT: String(port), COCKPIT_NO_OPEN: '1' }),
    encoding: 'utf8',
    timeout: 10_000,
  });
}

describe('CliUnknownWordIsAnError', () => {
  it('an unknown word exits 2 and touches nothing', () => {
    const candidates = [
      // typos of real commands, and domains an older CLI would not know
      'sesion', 'brwser', 'codgraph', 'snapshot', 'task', 'skill', 'bot',
      ...words(16),
    ].filter((w) => !names.has(w));
    const problems: string[] = [];
    for (const w of candidates) {
      const cwd = mkdtempSync(join(tmpdir(), 'cockpit-unknown-'));
      try {
        const before = hits.length;
        const r = run([w, 'wait'], cwd);
        if (r.status !== 2) problems.push(`${w}: exit ${r.status} (${(r.stdout + r.stderr).trim().slice(0, 100)})`);
        else if (!/unknown command/i.test(r.stderr)) problems.push(`${w}: stderr does not say "unknown command"`);
        if (readdirSync(cwd).length > 0) problems.push(`${w}: created ${readdirSync(cwd).join(', ')}`);
        if (hits.length !== before) problems.push(`${w}: contacted the server`);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('the error suggests the path spelling for opening a new directory', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cockpit-unknown-'));
    try {
      const r = run(['myproj'], cwd);
      expect(r.stderr).toContain('./myproj');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('something that reads as a path still opens (and creates) a project', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cockpit-path-'));
    try {
      const r = run(['./newproj'], cwd);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(cwd, 'newproj'))).toBe(true);
      // An existing directory named like a word is a path too.
      const r2 = run(['newproj'], cwd);
      expect(r2.status, r2.stderr).toBe(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20_000);
});
