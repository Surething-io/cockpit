/**
 * Constraint: CliWorksFromAnyCaller (invariant, L3) — PDR-0004.
 *
 * Every registry command, run from a plain terminal (no COCKPIT_* at all, no run
 * id, no port), against a server that answers:
 *   - reaches the server when it names an endpoint, and ends 0 (or 1 = empty
 *     result) — never "only works inside an agent run";
 *   - names its caller on every request: `--as` > COCKPIT_CALLER > run id >
 *     a guess, so the header is never missing;
 *   - prints the board link when it changes something — on stderr, so stdout
 *     stays the command's value (in the document with --json);
 *   - with `--json`, prints one JSON document carrying the output version.
 *
 * Why: Cockpit's capabilities are meant to be embedded in any agent loop
 * (Claude Code or Codex in a terminal, an editor agent, a script). `secret`
 * exited without COCKPIT_RUN_ID, delegation could not name an engine-less
 * caller, and a scheduled task could only be created against an open chat tab.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROBE_LINK, cleanupAll, probesOf, loadRegistry, runCli, startStub,
  type Hit, type Registry,
} from './cliHarness';

let reg: Registry;
beforeAll(async () => { reg = await loadRegistry(); });
afterAll(cleanupAll);

async function runAll(
  extraArgs: string[],
  env: Record<string, string>,
  check: (ex: ReturnType<typeof probesOf>[number], r: Awaited<ReturnType<typeof runCli>>, hits: Hit[]) => string | null,
): Promise<string[]> {
  const problems: string[] = [];
  for (const ex of probesOf(reg)) {
    const { port, hits } = await startStub();
    const r = await runCli([...ex.argv, ...extraArgs], { port, env });
    const p = r.fellThrough ? 'not a command: read as a project directory' : check(ex, r, hits);
    if (p) problems.push(`cockpit ${[...ex.argv, ...extraArgs].join(' ')}: ${p}`);
  }
  return problems;
}

describe('CliWorksFromAnyCaller', () => {
  it('every command works with no COCKPIT_* in the environment', async () => {
    const problems = await runAll([], {}, (ex, r, hits) => {
      if (r.code === null) return 'timed out';
      if (r.code !== 0 && r.code !== 1) return `exit ${r.code}: ${r.stderr.trim().slice(0, 160)}`;
      if (ex.verb.endpoint && hits.length === 0) return 'never reached the server';
      return null;
    });
    expect(problems).toEqual([]);
  }, 600_000);

  it('every request names its caller, and --as wins over COCKPIT_CALLER', async () => {
    const guessed = await runAll([], {}, (ex, _r, hits) =>
      hits.find((h) => !h.headers['x-cockpit-caller']) ? 'a request without x-cockpit-caller' : null);
    const fromEnv = await runAll([], { COCKPIT_CALLER: 'env-agent' }, (_ex, _r, hits) =>
      hits.find((h) => h.headers['x-cockpit-caller'] !== 'env-agent') ? 'COCKPIT_CALLER ignored' : null);
    const fromFlag = await runAll(['--as', 'flag-agent'], { COCKPIT_CALLER: 'env-agent' }, (_ex, _r, hits) =>
      hits.find((h) => h.headers['x-cockpit-caller'] !== 'flag-agent') ? '--as did not win' : null);
    expect([...guessed, ...fromEnv, ...fromFlag]).toEqual([]);
  }, 900_000);

  it('every command that changes something Cockpit keeps prints the board link', async () => {
    const problems = await runAll([], {}, (ex, r) =>
      reg.recorded(ex.verb) && !(r.stdout + r.stderr).includes(PROBE_LINK) ? 'no link in the output' : null);
    expect(problems).toEqual([]);
  }, 600_000);

  it('--json prints one document with the output version', async () => {
    const problems = await runAll(['--json'], {}, (_ex, r) => {
      try {
        const doc = JSON.parse(r.stdout);
        return doc?.version === reg.OUTPUT_VERSION ? null : `version ${doc?.version}`;
      } catch {
        return `not JSON: ${r.stdout.slice(0, 80)}`;
      }
    });
    expect(problems).toEqual([]);
  }, 600_000);
});
