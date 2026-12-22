// `cockpit doctor`: each check's states, and the promise that it never prints a key.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { collectChecks, formatChecks, versionAtLeast } from './cock-doctor.mjs';

const healthy = {
  nodeVersion: '24.1.0',
  requiredNode: '>=22.19.0',
  platform: 'darwin',
  home: '/h/.cockpit',
  cli: '1.2.3',
  exists: () => true,
  mode: () => 0o40700,
  readFile: () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); },
  findRunning: async () => ({ port: 3457, version: '1.2.3' }),
  missingBinaries: async () => [],
  bridgeManifests: async () => ['Google/Chrome'],
};
const byId = (checks, id) => checks.find((c) => c.id === id);
const problems = (checks) => checks.filter((c) => c.status === 'warn' || c.status === 'fail');

describe('cockpit doctor', () => {
  it('a healthy machine has no problems; unset optional parts are info, not problems', async () => {
    const checks = await collectChecks(healthy);
    expect(problems(checks)).toEqual([]);
    expect(byId(checks, 'api-keys-missing')?.status).toBe('info');
    expect(formatChecks(checks)).toContain('No problems found.');
  });

  it('names each problem with its fix', async () => {
    const checks = await collectChecks({
      ...healthy,
      nodeVersion: '20.11.0',
      mode: () => 0o40755,
      findRunning: async () => ({ port: 3457, version: '1.2.0' }),
      missingBinaries: async () => ['Codex'],
    });
    expect(byId(checks, 'node')).toMatchObject({ status: 'fail' });
    expect(byId(checks, 'data-dir')).toMatchObject({ status: 'warn', fix: expect.stringContaining('chmod 700') });
    expect(byId(checks, 'server')).toMatchObject({ status: 'warn', fix: expect.stringContaining('cockpit restart') });
    expect(byId(checks, 'engine-binaries')).toMatchObject({ status: 'warn', summary: expect.stringContaining('Codex') });
    for (const c of problems(checks)) expect(c.fix).toBeTruthy();
    const text = formatChecks(checks);
    expect(text).toContain('4 problems found.');
    expect(text).toContain('fix: ');
  });

  it('a stopped server or an unregistered bridge is info with the next step', async () => {
    const checks = await collectChecks({ ...healthy, findRunning: async () => null, bridgeManifests: async () => [] });
    expect(byId(checks, 'server')).toMatchObject({ status: 'info', fix: 'cockpit start' });
    expect(byId(checks, 'browser-bridge')).toMatchObject({ status: 'info' });
    expect(problems(checks)).toEqual([]);
  });

  it('reports which engines have a key, never the key', async () => {
    const key = 'sk-doctor-must-not-print-0123456789';
    const checks = await collectChecks({
      ...healthy,
      readFile: (p) => (p === join(healthy.home, 'kimi', 'credentials.json') ? JSON.stringify({ apiKey: key }) : JSON.stringify({ apiKey: '  ' })),
    });
    expect(byId(checks, 'api-keys')?.summary).toBe('API key saved for Kimi');
    expect(byId(checks, 'api-keys-missing')?.summary).toContain('DeepSeek');
    expect(JSON.stringify(checks)).not.toContain(key);
  });

  it('runs end to end without a server: --json is one document, exit 1 on a problem', () => {
    const home = mkdtempSync(join(tmpdir(), 'cockpit-doctor-'));
    mkdirSync(join(home, 'kimi'));
    const key = 'sk-e2e-never-printed-0123456789abcdef';
    writeFileSync(join(home, 'kimi', 'credentials.json'), JSON.stringify({ apiKey: key }));
    chmodSync(home, 0o755); // a problem on POSIX
    const run = spawnSync(process.execPath, [join(__dirname, 'cockpit.mjs'), 'doctor', '--json'], {
      env: { ...process.env, COCKPIT_HOME: home, COCKPIT_PORT: '1' },
      encoding: 'utf8',
    });
    expect(run.stdout).not.toContain(key);
    const doc = JSON.parse(run.stdout);
    expect(doc.version).toBe(1);
    expect(doc.checks.find((c) => c.id === 'server')?.status).toBe('info');
    expect(doc.checks.find((c) => c.id === 'api-keys')?.summary).toContain('Kimi');
    if (process.platform !== 'win32') {
      expect(doc.ok).toBe(false);
      expect(run.status).toBe(1);
    }
  });

  it('versionAtLeast compares numerically', () => {
    expect(versionAtLeast('22.19.0', '>=22.19.0')).toBe(true);
    expect(versionAtLeast('22.9.0', '>=22.19.0')).toBe(false);
    expect(versionAtLeast('v24.0.0', '22.19.0')).toBe(true);
  });
});
