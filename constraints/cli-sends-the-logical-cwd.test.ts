/**
 * Constraint: CliSendsTheLogicalCwd (invariant, L3) — PDR-0004.
 *
 * Cockpit keys a project by the path it was opened with. A shell standing in
 * a symlinked directory (`/tmp/x` on macOS is `/private/tmp/x`; a checkout
 * linked into ~/code) reports that path as `$PWD`, while `process.cwd()` is the
 * resolved target. A command that sends the resolved path addresses a project
 * Cockpit has never heard of: `comment list` found no comments, a snapshot
 * landed in a second shadow repo, a task ran in a "new" project.
 *
 * So: every registry command, run from a symlinked directory — with its own
 * `--cwd` value turned into `.` — never sends the resolved path, anywhere in a
 * request. One place decides (bin/cli/client.mjs logicalCwd / projectDir).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupAll, examplesOf, loadRegistry, runCli, startStub, type Registry } from './cliHarness';

let reg: Registry;
let root: string;
let link: string;
let realName: string;
beforeAll(async () => {
  reg = await loadRegistry();
  root = mkdtempSync(join(tmpdir(), 'cockpit-logical-'));
  const real = join(root, `real-${Date.now().toString(36)}`);
  mkdirSync(real);
  link = join(root, 'linked-project');
  symlinkSync(real, link, 'dir');
  realName = basename(realpathSync(real));
});
afterAll(() => {
  cleanupAll();
  rmSync(root, { recursive: true, force: true });
});

const withDotCwd = (argv: string[]) => argv.map((a, i) => (argv[i - 1] === '--cwd' ? '.' : a));

describe('CliSendsTheLogicalCwd', () => {
  it('no command sends the resolved path of a symlinked cwd', async () => {
    const problems: string[] = [];
    let sentCwd = 0;
    for (const ex of examplesOf(reg)) {
      const argv = withDotCwd(ex.argv);
      const { port, hits } = await startStub();
      const r = await runCli(argv, { port, cwd: link, env: { PWD: link } });
      if (r.fellThrough) { problems.push(`cockpit ${argv.join(' ')}: not a command`); continue; }
      for (const h of hits) {
        const sent = decodeURIComponent(h.url) + (h.body ?? '');
        if (sent.includes(realName)) problems.push(`cockpit ${argv.join(' ')}: sent the resolved path (${h.method} ${h.url.split('?')[0]})`);
        if (sent.includes(link)) sentCwd++;
      }
    }
    expect(problems).toEqual([]);
    // The check above is vacuous unless commands do send a cwd from here.
    expect(sentCwd).toBeGreaterThan(5);
  }, 600_000);
});
