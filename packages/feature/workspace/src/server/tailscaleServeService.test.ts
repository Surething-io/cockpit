import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, ManagedRuntime } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectTailscale, selectServePort, tailscaleCandidates, TailscaleError } from './tailscaleCli';
import { makeTailscaleServeLayer, registerTailscaleServeApi, TailscaleServeService } from './tailscaleServeService';
import { GET, POST } from './api/tailscale-serve';

vi.mock('./tailscaleCli', async (importOriginal) => ({
  ...await importOriginal<typeof import('./tailscaleCli')>(),
  inspectTailscale: vi.fn(),
}));

const enable = vi.mocked(inspectTailscale);
const endpoint = 'https://cockpit.example.ts.net:8443';
let directory: string;
let runtimes: Array<{ dispose(): Promise<void> }> = [];

beforeEach(async () => {
  enable.mockReset();
  directory = await mkdtemp(join(tmpdir(), 'cockpit-tailscale-'));
  await mkdir(join(directory, 'bin'));
  await writeFile(join(directory, 'bin', 'tailscale-serve-worker.mjs'), `
    import { writeFileSync } from 'node:fs';
    const [executable, command, mode, port, backend] = process.argv.slice(2);
    if (command !== 'serve' || mode !== '--bg=false' || port !== '--https=8443') process.exit(1);
    writeFileSync(new URL('../backend', import.meta.url), backend);
    console.log(${JSON.stringify(endpoint)});
    process.stdin.resume();
  `);
});

afterEach(async () => {
  for (const runtime of runtimes) await runtime.dispose();
  runtimes = [];
  await rm(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function runtime(hasToken = true) {
  const result = ManagedRuntime.make(makeTailscaleServeLayer({
    home: directory,
    root: directory,
    port: 3457,
    hasToken,
    createServer: () => createServer((_req, res) => res.end('Cockpit')),
    onChange: () => {},
  }));
  runtimes.push(result);
  return result;
}

describe('Tailscale Serve settings', () => {
  it('requires an active token and can read its disabled state without probing Tailscale', async () => {
    vi.stubEnv('COCKPIT_TOKEN', '');
    const run = runtime(false);
    const service = await run.runPromise(TailscaleServeService);
    const unregister = registerTailscaleServeApi(service);
    try {
      expect(await run.runPromise(service.read)).toMatchObject({ state: 'token', enabled: false });
      expect(await run.runPromise(service.configure(true))).toMatchObject({ state: 'token', enabled: false });
      const req = (local: boolean, method: string) => new Request('http://localhost/api/tailscale-serve', {
        method, headers: { 'x-cockpit-local': local ? '1' : '0' },
      });
      expect((await POST(req(true, 'POST'))).status).toBe(403);
      expect((await GET(req(false, 'GET'))).status).toBe(403);
      expect(enable).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it('reports Tailscale missing only after enable and keeps the switch off', async () => {
    enable.mockReturnValue(Effect.fail(new TailscaleError({ state: 'notInstalled' })));
    const run = runtime();
    const service = await run.runPromise(TailscaleServeService);
    expect(await run.runPromise(service.read)).toMatchObject({ enabled: false, state: 'off' });
    expect(enable).not.toHaveBeenCalled();
    expect(await run.runPromise(service.configure(true))).toMatchObject({ enabled: false, state: 'notInstalled' });
    expect(enable).toHaveBeenCalledOnce();
  });

  it('holds a private listener only while enabled and restores the setting on restart', async () => {
    enable.mockReturnValue(Effect.succeed({ executable: 'tailscale', port: 8443, url: endpoint }));
    const first = runtime();
    const original = await first.runPromise(TailscaleServeService);
    expect(await first.runPromise(original.configure(true))).toEqual({ url: endpoint, state: 'active', enabled: true });
    expect(await first.runPromise(original.configure(true))).toMatchObject({ state: 'active' });
    expect(enable).toHaveBeenCalledOnce();
    const originalBackend = await readFile(join(directory, 'backend'), 'utf8');
    expect(originalBackend).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await fetch(originalBackend).then((response) => response.text())).toBe('Cockpit');
    await first.dispose();

    const second = runtime();
    const restored = await second.runPromise(TailscaleServeService);
    await vi.waitFor(async () => expect(await second.runPromise(restored.read)).toMatchObject({ state: 'active' }));
    const restoredBackend = await readFile(join(directory, 'backend'), 'utf8');
    expect(await second.runPromise(restored.configure(false))).toEqual({ url: null, state: 'off', enabled: false });
    await expect(fetch(restoredBackend)).rejects.toThrow();
    expect(JSON.parse(await readFile(join(directory, 'tailscale-dns.json'), 'utf8'))).toEqual({ enabled: false });
  });

  it('finds platform CLI candidates and avoids the local port and existing Serve or Funnel rules', () => {
    expect(tailscaleCandidates('darwin')).toContain('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(tailscaleCandidates('win32', { ProgramFiles: 'C:\\Program Files' }))
      .toContain('C:\\Program Files\\Tailscale\\tailscale.exe');
    expect(tailscaleCandidates('linux')).toContain('/usr/bin/tailscale');
    expect(selectServePort(null, 3457)).toBe(443);
    expect(selectServePort({ Foreground: { next: { TCP: { '8443': {} } } } }, 443)).toBe(9443);
    expect(selectServePort({ TCP: { '443': {}, '8443': {} }, AllowFunnel: { 'node.example.ts.net:9443': true } }, 3457)).toBeUndefined();
  });
});
