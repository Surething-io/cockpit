/**
 * Constraint: CliHelpNeverActs (invariant, L3) — PDR-0004.
 *
 * `--help` (or `-h`) anywhere in a command line asks how the command works; it
 * never runs it. For every registry command, its example with `--help`
 * appended exits 0, prints usage, and sends no request that does the work —
 * the only request allowed is a read the help itself shows (a bubble's status
 * next to its actions), and never one to the verb's own endpoint.
 *
 * Why: `cockpit browser <id> screenshot --help` took a screenshot — the flag
 * was parsed as `help=true` and the action ran. An agent reaches for `--help`
 * precisely when it does not know what a verb does; on `close`, `restore` or
 * `rm` that is the worst moment to act.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupAll, examplesOf, loadRegistry, runCli, startStub, type Registry } from './cliHarness';

let reg: Registry;
beforeAll(async () => { reg = await loadRegistry(); });
afterAll(cleanupAll);

describe('CliHelpNeverActs', () => {
  for (const flag of ['--help', '-h']) {
    it(`every command with ${flag} prints usage and does nothing`, async () => {
      const problems: string[] = [];
      for (const ex of examplesOf(reg)) {
        const argv = [...ex.argv, flag];
        const { port, hits } = await startStub();
        const r = await runCli(argv, { port, env: {} });
        const where = `cockpit ${argv.join(' ')}`;
        if (r.fellThrough) { problems.push(`${where}: not a command`); continue; }
        if (r.code !== 0) problems.push(`${where}: exit ${r.code}`);
        if (!/usage/i.test(r.stdout + r.stderr)) problems.push(`${where}: printed no usage`);
        const own = ex.verb.endpoint?.path;
        const acted = hits.filter((h) => h.method !== 'GET' || (own && h.url.split('?')[0] === own));
        if (acted.length) problems.push(`${where}: sent ${acted.map((h) => `${h.method} ${h.url.split('?')[0]}`).join(', ')}`);
      }
      expect(problems).toEqual([]);
    }, 600_000);
  }
});
