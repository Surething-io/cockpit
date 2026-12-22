/**
 * Constraint: CliExitCodeIgnoresFormat (invariant, L3) — PDR-0004.
 *
 * `--json` changes what a command prints, never what its exit code says. For
 * every registry probe, run against the same stub answer, the plain run and the
 * `--json` run exit with the same code: 1 for an empty result in both, 2 for
 * an unknown or ambiguous name in both, and so on.
 *
 * Why: the exit code is the part of the output a script and an agent's tool
 * read without parsing. codegraph exited 1 for "no callers" in plain output and
 * 0 for the same answer with `--json`, so a caller switching to `--json` for
 * the fields silently lost "empty" — and a skill told agents "only exit 1 means
 * found it and it has none", which was true of one format only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry } from './cliHarness';

let reg: Registry;
let port: number;
beforeAll(async () => {
  reg = await loadRegistry();
  port = (await startStub()).port;
});
afterAll(cleanupAll);

describe('CliExitCodeIgnoresFormat', () => {
  it('every command exits with the same code with and without --json', async () => {
    const problems: string[] = [];
    for (const p of probesOf(reg)) {
      const plain = await runCli(p.argv, { port });
      const json = await runCli([...p.argv, '--json'], { port });
      if (plain.code !== json.code) {
        problems.push(`cockpit ${p.argv.join(' ')}: exit ${plain.code} plain, ${json.code} with --json`);
      }
    }
    expect(problems).toEqual([]);
  }, 300_000);
});
