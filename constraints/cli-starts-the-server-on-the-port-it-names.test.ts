/**
 * Constraint: CliStartsTheServerOnThePortItNames (invariant, L3).
 *
 * The port the launcher resolves (--port / PORT > COCKPIT_PORT > the default) is the port
 * the server it starts listens on, in the foreground and with `cockpit start`.
 *
 * Why: server.mjs reads only PORT. The launcher looked for a running server on COCKPIT_PORT
 * and then started one without passing it on, so `COCKPIT_PORT=4000 cockpit` listened on
 * 3457, and `COCKPIT_PORT=4000 cockpit start` waited on 4000 for a server that never came.
 * server.mjs itself must not read COCKPIT_PORT: every shell inside Cockpit carries it, and
 * `npm run dev` typed there would claim the port of the server it runs in.
 */
import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, describe, expect, it } from 'vitest';
import { ENTRY, ROOT, callerEnv } from './cliHarness';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Runs the launcher in the foreground with a `node` on PATH that only says which PORT it was given. */
function foregroundPort(args: string[], env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-launch-port-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'node'), '#!/bin/sh\necho "server PORT=$PORT"\n');
  chmodSync(join(dir, 'node'), 0o755);
  // Dev mode only skips the check for a production build; the port rule is the same.
  const r = spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: dir, encoding: 'utf8',
    env: callerEnv({ COCKPIT_HOME: dir, COCKPIT_ENV: 'dev', COCKPIT_NO_OPEN: '1', PATH: `${dir}${delimiter}${process.env.PATH}`, ...env }),
  });
  const port = /server PORT=(\d*)/.exec(r.stdout)?.[1];
  if (port === undefined) {
    throw new Error(`The launcher did not start the server: status=${r.status} signal=${r.signal} error=${r.error}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  return port;
}

describe.skipIf(process.platform === 'win32')('CliStartsTheServerOnThePortItNames', () => {
  it('in the foreground', () => {
    // The launcher first asks the port whether a server answers there. fetch refuses these
    // ports outright, so none does; a higher one may belong to another test's server.
    expect(foregroundPort([], { COCKPIT_PORT: '1' })).toBe('1');
    expect(foregroundPort(['--port', '7'], { COCKPIT_PORT: '1' })).toBe('7');
    expect(foregroundPort([], { COCKPIT_PORT: '1', PORT: '9' })).toBe('9');
  });

  it('with `cockpit start`', async () => {
    const { serverEnv } = (await import(pathToFileURL(join(ROOT, 'bin/cockpitHome.mjs')).href)) as {
      serverEnv(env: Record<string, string>): Record<string, string>;
    };
    expect(serverEnv({ COCKPIT_PORT: '45871' }).PORT).toBe('45871');
    expect(serverEnv({ COCKPIT_PORT: '45871', PORT: '45873' }).PORT).toBe('45873');
    expect(serverEnv({}).PORT).toBe('3457');
    const start = readFileSync(join(ROOT, 'bin/cock-service.mjs'), 'utf8');
    expect(start).toMatch(/const env = \{ \.\.\.serverEnv\(\)/);
  });
});
