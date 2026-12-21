/**
 * The CLI shim: `<COCKPIT_HOME>/bin/cockpit`, written by the server at boot
 * (ADR-0005).
 *
 * It runs THIS server's own CLI (its package's bin, under the node the server
 * runs on) against THIS data dir and port, so the commands an agent runs can never be a
 * different version than the server that told it to run them. Without it, the
 * `cockpit` on PATH is whatever package was installed last — for the dev
 * instance, never this checkout — and a skill written for the new CLI hit an
 * old one.
 *
 * How it is found: the server exports its absolute path as `COCKPIT_CLI`, which
 * every child inherits, and `{{COCKPIT_CLI}}` in a skill expands to it
 * (packages/shared/utils/src/cliName.ts). The shim's directory is also put
 * first on the server's PATH, but that is only a convenience: a login shell
 * (`zsh -l`, `bash -l` — how terminals and some agents start) rebuilds PATH from
 * the profile and puts the installed `cockpit` ahead of it. An environment
 * variable survives that; a PATH position does not.
 *
 * Pinned by constraints/cli-shim-runs-the-server-cli.test.ts.
 */
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** A POSIX shell word for `s`: bare when safe, single-quoted otherwise. */
export function shellWord(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

function writeAtomic(file, text, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/**
 * Write the shim for the CLI entry `entry` (an absolute path to bin/cockpit.mjs
 * or bin/cockpit-dev.mjs) into `<home>/bin`. Returns the path to name it by —
 * forward slashes, so it works in Git Bash on Windows too; `cmd` and
 * PowerShell resolve the extensionless name to the `.cmd` beside it.
 */
export function writeCliShim({ home, port, entry, node = process.execPath }) {
  const dir = join(home, 'bin');
  mkdirSync(dir, { recursive: true });
  const sh = join(dir, 'cockpit');
  writeAtomic(sh, [
    '#!/bin/sh',
    '# Written by the Cockpit server at boot: runs that server\'s own CLI.',
    // Pinned, not defaulted: the shim speaks for the server that wrote it even
    // when called from a shell another instance set up (a dev server started
    // from an agent of the installed one inherits that one's COCKPIT_*).
    `COCKPIT_HOME=${shellWord(home.replaceAll('\\', '/'))}; COCKPIT_PORT=${port}; export COCKPIT_HOME COCKPIT_PORT`,
    `exec ${shellWord(node.replaceAll('\\', '/'))} ${shellWord(entry.replaceAll('\\', '/'))} "$@"`,
    '',
  ].join('\n'), 0o755);
  if (process.platform === 'win32') {
    writeAtomic(`${sh}.cmd`, [
      '@echo off',
      `set "COCKPIT_HOME=${home}"`,
      `set "COCKPIT_PORT=${port}"`,
      `"${node}" "${entry}" %*`,
      '',
    ].join('\r\n'), 0o755);
  }
  return sh.replaceAll('\\', '/');
}

/**
 * Write the shim and make it this process's CLI: `COCKPIT_CLI` names it and its
 * directory goes first on PATH, so every child spawned from here inherits both.
 */
export function installCliShim({ home, port, entry }) {
  const cli = writeCliShim({ home, port, entry });
  process.env.COCKPIT_CLI = cli;
  const dir = join(home, 'bin');
  const rest = (process.env.PATH ?? '').split(delimiter).filter((p) => p && p !== dir);
  process.env.PATH = [dir, ...rest].join(delimiter);
  return cli;
}
