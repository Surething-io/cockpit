/**
 * Constraint: CliFindsItsServerOneWay (invariant, L2 + end-to-end L3).
 *
 * Every `cockpit <subcommand>` client reaches the server the same way:
 * COCKPIT_PORT (set by the server for everything it spawns) > the port the
 * server owning this data dir recorded in <COCKPIT_HOME>/server.json > 3457.
 * One definition, bin/cockpitHome.mjs `serverPort()`.
 *
 * Why: four clients each carried their own copy (one of them ignored
 * server.json and read the generic PORT), and bin/cockpit.mjs pinned
 * COCKPIT_PORT=3457 before routing subcommands — so the server.json fallback
 * never ran, and every subcommand typed in a plain terminal hit 3457 even
 * when the instance was isolated with COCKPIT_HOME on another port.
 */
import { spawn, spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const HOME_MODULE = pathToFileURL(join(ROOT, 'bin/cockpitHome.mjs')).href;

const dirs: string[] = [];
const servers: Server[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const s of servers) s.close();
});

const freshHome = () => {
  const d = mkdtempSync(join(tmpdir(), 'cockpit-cli-port-'));
  dirs.push(d);
  return d;
};

/** An env with no inherited Cockpit routing — as in a plain terminal. */
function plainEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['COCKPIT_PORT', 'COCKPIT_HOME', 'COCKPIT_ENV', 'PORT']) delete env[k];
  return { ...env, ...extra };
}

describe('serverPort() over every input', () => {
  const SERVER_JSON: Array<[string, string | null, string]> = [
    // [case, server.json contents (null = absent), port it yields when COCKPIT_PORT is unset]
    ['records a port', JSON.stringify({ pid: 1, port: 4555 }), '4555'],
    ['absent', null, '3457'],
    ['malformed', '{not json', '3457'],
    ['no port field', JSON.stringify({ pid: 1 }), '3457'],
    ['null port', JSON.stringify({ port: null }), '3457'],
  ];

  for (const [name, contents, unsetExpected] of SERVER_JSON) {
    for (const envPort of [undefined, '4001']) {
      it(`server.json ${name}, COCKPIT_PORT ${envPort ?? 'unset'}`, () => {
        const home = freshHome();
        if (contents !== null) writeFileSync(join(home, 'server.json'), contents);
        const r = spawnSync(process.execPath, [
          '--input-type=module', '-e',
          `const { serverPort } = await import(${JSON.stringify(HOME_MODULE)}); process.stdout.write(String(serverPort()));`,
        ], { env: plainEnv({ COCKPIT_HOME: home, ...(envPort ? { COCKPIT_PORT: envPort } : {}) }), encoding: 'utf8' });
        expect(r.stderr).toBe('');
        expect(r.stdout).toBe(envPort ?? unsetExpected);
      });
    }
  }
});

describe('every subcommand client, through the real entry point', () => {
  // Minimal invocations that make each client send one request.
  const SUBCOMMANDS: string[][] = [
    ['browser', 'tabs'],
    ['terminal', 'list'],
    ['codegraph', 'search', 'x'],
    ['connection', 'list'],
  ];

  async function listen(): Promise<{ port: number; hits: string[] }> {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, data: [] }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as AddressInfo).port, hits };
  }

  for (const argv of SUBCOMMANDS) {
    it(`cockpit ${argv.join(' ')} reaches the instance recorded in COCKPIT_HOME/server.json`, async () => {
      const { port, hits } = await listen();
      const home = freshHome();
      writeFileSync(join(home, 'server.json'), JSON.stringify({ pid: process.pid, port }));
      const child = spawn(process.execPath, [join(ROOT, 'bin/cockpit.mjs'), ...argv], {
        env: plainEnv({ COCKPIT_HOME: home }), stdio: ['ignore', 'pipe', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { child.kill(); resolve(); }, 8000);
        child.on('exit', () => { clearTimeout(timer); resolve(); });
      });
      expect(hits.length, `no request reached :${port}; stderr: ${err.slice(0, 300)}`).toBeGreaterThan(0);
    }, 15_000);
  }
});
