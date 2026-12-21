/**
 * Constraint: CliShimRunsTheServerCli (invariant, L2) — PDR-0004 / ADR-0005.
 *
 * What an agent the server spawned runs as "the Cockpit CLI" is the server's
 * own CLI, whatever `cockpit` comes first on PATH:
 *   - the shim (bin/cli/shim.mjs) runs the entry it was written for, with every
 *     argument passed through as given, against the server's data dir and port
 *     even when the caller's environment names another instance — also from a
 *     home path with spaces or quotes;
 *   - `{{COCKPIT_CLI}}` (cockpitCliCommand) pasted into a shell command line
 *     reaches that shim even when a different `cockpit` is first on PATH;
 *   - the server installs it before it can spawn anything, and the console
 *     terminal environment (rebuilt from scratch) carries COCKPIT_CLI on.
 *
 * Why: skills named `cockpit-dev` / `cockpit`, which resolved through PATH to
 * the last installed package — for the dev instance never the checkout serving
 * the skill — so a new skill ran an old CLI. Prepending the shim to PATH is not
 * enough: a login shell (`zsh -l`, `bash -l`) rebuilds PATH from the profile and
 * puts the installed `cockpit` back in front. An environment variable survives.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ROOT } from './cliHarness';

const SHIM = join(ROOT, 'bin/cli/shim.mjs');
const posix = process.platform !== 'win32';
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** An entry that reports what it was run with. */
function echoEntry(): string {
  const f = join(tempDir('cockpit-shim-entry-'), 'entry.mjs');
  writeFileSync(f, 'process.stdout.write(JSON.stringify({ home: process.env.COCKPIT_HOME, port: process.env.COCKPIT_PORT, argv: process.argv.slice(2) }));\n');
  return f;
}

describe('CliShimRunsTheServerCli', () => {
  it.skipIf(!posix)('the shim runs its entry with every argument as given, against its server', async () => {
    const { writeCliShim } = await import(SHIM);
    const entry = echoEntry();
    const args = ['session', 'a b', "it's", '$HOME', '"q"', '', '--json'];
    for (const name of ['plain', 'with space', "with 'quote"]) {
      const home = join(tempDir('cockpit-shim-home-'), name);
      const cli = writeCliShim({ home, port: 45678, entry });
      const env = { ...process.env };
      delete env.COCKPIT_HOME;
      delete env.COCKPIT_PORT;
      const out = JSON.parse(execFileSync(cli, args, { env, encoding: 'utf8' }));
      expect(out, name).toEqual({ home, port: '45678', argv: args });
      // Called from a shell another instance set up: still its own server.
      const other = JSON.parse(execFileSync(cli, [], {
        env: { ...env, COCKPIT_HOME: '/elsewhere', COCKPIT_PORT: '3457' }, encoding: 'utf8',
      }));
      expect({ home: other.home, port: other.port }).toEqual({ home, port: '45678' });
    }
  });

  it.skipIf(!posix)('{{COCKPIT_CLI}} in a command line runs the server CLI, not the cockpit on PATH', async () => {
    const { installCliShim } = await import(SHIM);
    const { cockpitCliCommand } = await import('../packages/shared/utils/src/cliName');
    const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
    // A different `cockpit` first on PATH, as after a login shell's reorder.
    const other = tempDir('cockpit-other-');
    writeFileSync(join(other, 'cockpit'), '#!/bin/sh\necho 0.0.0-other\n');
    chmodSync(join(other, 'cockpit'), 0o755);

    const saved = { PATH: process.env.PATH, COCKPIT_CLI: process.env.COCKPIT_CLI };
    try {
      for (const name of ['plain', 'with space']) {
        const home = join(tempDir('cockpit-shim-home-'), name);
        mkdirSync(home, { recursive: true });
        installCliShim({ home, port: 45678, entry: join(ROOT, 'bin/cockpit.mjs') });
        const line = `${cockpitCliCommand()} --version`;
        const out = execFileSync('/bin/sh', ['-c', line], {
          env: { ...process.env, PATH: `${other}:${process.env.PATH}` },
          encoding: 'utf8',
        }).trim();
        expect(out, `${name}: ${line}`).toBe(version);
      }
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.COCKPIT_CLI === undefined) delete process.env.COCKPIT_CLI;
      else process.env.COCKPIT_CLI = saved.COCKPIT_CLI;
    }
  }, 30_000);

  it('the server installs the shim before it can spawn anything', () => {
    const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8');
    const install = src.indexOf('installCliShim({');
    expect(install, 'server.mjs never calls installCliShim').toBeGreaterThan(-1);
    expect(install).toBeLessThan(src.indexOf('next({'));
  });

  it('a console terminal carries COCKPIT_CLI on', async () => {
    const saved = process.env.COCKPIT_CLI;
    process.env.COCKPIT_CLI = '/probe/bin/cockpit';
    try {
      const { buildChildEnv } = await import('../src/lib/effect/terminalHandler');
      expect(buildChildEnv().COCKPIT_CLI).toBe('/probe/bin/cockpit');
    } finally {
      if (saved === undefined) delete process.env.COCKPIT_CLI;
      else process.env.COCKPIT_CLI = saved;
    }
  });
});
