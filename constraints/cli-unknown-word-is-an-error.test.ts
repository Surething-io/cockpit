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
import { cleanupAll, loadRegistry, runCli, startStub } from './cliHarness';

let names: Set<string>;
let port: number;
/** Every request the stub got, the "is a server running" probe included (harness `hits` leaves it out). */
const requests: string[] = [];
beforeAll(async () => {
  const reg = await loadRegistry() as unknown as { commandNames: () => Set<string> };
  names = reg.commandNames();
  ({ port } = await startStub((hit) => { requests.push(hit.url); return undefined; }));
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

/**
 * Never spawnSync here: the stub answers from this process, so a blocked event
 * loop leaves the CLI's probe unanswered. It then concludes no server is running
 * and starts one — which fails without a production build (CI) — and a request
 * an unknown word did make would not be seen either.
 */
const run = (argv: string[], cwd: string) => runCli(argv, { port, cwd });

describe('CliUnknownWordIsAnError', () => {
  it('an unknown word exits 2 and touches nothing', async () => {
    const candidates = [
      // typos of real commands, and domains an older CLI would not know
      'sesion', 'brwser', 'codgraph', 'snapshot', 'task', 'skill', 'bot',
      ...words(16),
    ].filter((w) => !names.has(w));
    const problems: string[] = [];
    for (const w of candidates) {
      const cwd = mkdtempSync(join(tmpdir(), 'cockpit-unknown-'));
      try {
        const before = requests.length;
        const r = await run([w, 'wait'], cwd);
        if (r.code !== 2) problems.push(`${w}: exit ${r.code} (${(r.stdout + r.stderr).trim().slice(0, 100)})`);
        else if (!/unknown command/i.test(r.stderr)) problems.push(`${w}: stderr does not say "unknown command"`);
        if (readdirSync(cwd).length > 0) problems.push(`${w}: created ${readdirSync(cwd).join(', ')}`);
        if (requests.length !== before) problems.push(`${w}: contacted the server`);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('the error suggests the path spelling for opening a new directory', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cockpit-unknown-'));
    try {
      const r = await run(['myproj'], cwd);
      expect(r.stderr).toContain('./myproj');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('something that reads as a path still opens (and creates) a project', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cockpit-path-'));
    try {
      const r = await run(['./newproj'], cwd);
      expect(r.code, r.stderr).toBe(0);
      // Handed to the running server, not started as a second one.
      expect(r.stdout).toContain('already running');
      expect(existsSync(join(cwd, 'newproj'))).toBe(true);
      // An existing directory named like a word is a path too.
      const r2 = await run(['newproj'], cwd);
      expect(r2.code, r2.stderr).toBe(0);
      expect(r2.stdout).toContain('already running');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20_000);
});
