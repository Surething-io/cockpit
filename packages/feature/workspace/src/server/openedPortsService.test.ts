import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, ManagedRuntime } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectTailscale, selectOpenedPort, TailscaleError } from './tailscaleCli';
import { makeOpenedPortsLayer, OpenedPortsService, registerOpenedPortsApi } from './openedPortsService';
import { DELETE, GET, POST } from './api/opened-ports';

vi.mock('./tailscaleCli', async (importOriginal) => ({
  ...await importOriginal<typeof import('./tailscaleCli')>(),
  inspectTailscale: vi.fn(),
}));

const inspect = vi.mocked(inspectTailscale);
const host = 'https://machine.example.ts.net';
let directory: string;
let service: Server;
let servicePort: number;
let cleanups: Array<() => unknown> = [];

beforeEach(async () => {
  vi.stubEnv('COCKPIT_TOKEN', 'secret');
  inspect.mockReset();
  inspect.mockImplementation((select) => Effect.sync(() => {
    const port = select(null)!;
    return { executable: 'tailscale', port, url: `${host}:${port}` };
  }));
  directory = await mkdtemp(join(tmpdir(), 'cockpit-ports-'));
  await mkdir(join(directory, 'bin'));
  // Prints the address like Tailscale does, and ends when told to through a file.
  await writeFile(join(directory, 'bin', 'tailscale-serve-worker.mjs'), `
    import { existsSync, writeFileSync } from 'node:fs';
    const [, , , port, backend] = process.argv.slice(2);
    writeFileSync(new URL('../backend', import.meta.url), backend);
    console.log('${host}:' + port.split('=')[1] + '/');
    process.stdin.once('end', () => process.exit()).resume();
    setInterval(() => { if (existsSync(new URL('../stop', import.meta.url))) process.exit(); }, 20);
  `);
  service = createServer((_req, res) => res.end('the service'));
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  servicePort = (service.address() as AddressInfo).port;
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
  service.closeAllConnections();
  service.close();
  await rm(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function start({ hasToken = true, port = 3457 } = {}) {
  const onChange = vi.fn();
  const runtime = ManagedRuntime.make(makeOpenedPortsLayer({
    root: directory, port, hasToken, onChange, createServer: (proxy) => createServer(proxy.request),
  }));
  cleanups.push(() => runtime.dispose());
  cleanups.push(registerOpenedPortsApi(await runtime.runPromise(OpenedPortsService)));
  return onChange;
}

const COCKPIT = 'https://machine.example.ts.net';
const call = async (route: typeof GET, method: string, body?: unknown, origin = COCKPIT) => {
  // As sent by a signed-in phone, not by the machine itself.
  const response = await route(new Request('http://localhost/api/opened-ports', {
    method, headers: { 'x-cockpit-local': '0', origin }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
};
const at = (port: unknown, host: unknown = 'localhost', confirmed: unknown = true) => ({ host, port, confirmed });
const backend = () => readFile(join(directory, 'backend'), 'utf8');

describe('opened ports', () => {
  it('opens a port for a signed-in phone, once, and closes it for good', async () => {
    const onChange = await start();
    expect((await call(GET, 'GET')).body).toMatchObject({ ports: [] });
    const opened = { ports: [{ host: 'localhost', port: servicePort, url: expect.stringContaining(host) }], failure: null };
    expect((await call(POST, 'POST', at(servicePort))).body).toEqual(opened);
    expect((await call(POST, 'POST', at(servicePort))).body).toEqual(opened);
    expect(JSON.stringify((await call(GET, 'GET')).body)).not.toContain('secret');
    expect(inspect).toHaveBeenCalledOnce();
    const address = await backend();
    expect(await fetch(address).then((response) => response.text())).toBe('the service');

    expect((await call(DELETE, 'DELETE', at(servicePort))).body).toMatchObject({ ports: [] });
    await expect(fetch(address)).rejects.toThrow();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('opens nothing without a yes, and finds a port already open', async () => {
    await start();
    const closed = { ports: [], failure: 'closed' };
    for (const confirmed of [false, null, 'true']) {
      expect((await call(POST, 'POST', at(servicePort, 'localhost', confirmed))).body).toEqual(closed);
    }
    expect(inspect).not.toHaveBeenCalled();
    await call(POST, 'POST', at(servicePort));
    expect((await call(POST, 'POST', at(servicePort, 'localhost', false))).body).toMatchObject({ ports: [{ port: servicePort }], failure: null });
    // Closed on another device meanwhile: asking again must not bring it back.
    await call(DELETE, 'DELETE', at(servicePort));
    expect((await call(POST, 'POST', at(servicePort, 'localhost', false))).body).toEqual(closed);
  });

  it('reaches the program the link names when two share a port number', async (ctx) => {
    const other = createServer((_req, res) => res.end('another program'));
    const bound = await new Promise<boolean>((resolve) => {
      other.once('error', () => resolve(false));
      other.listen(servicePort, '::1', () => resolve(true));
    });
    if (!bound) return ctx.skip();
    cleanups.push(() => { other.closeAllConnections(); other.close(); });
    await start();
    for (const [name, answer] of [['127.0.0.1', 'the service'], ['[::1]', 'another program'], ['localhost', 'the service']]) {
      expect((await call(POST, 'POST', at(servicePort, name))).body.failure).toBeNull();
      expect(await fetch(await backend()).then((response) => response.text())).toBe(answer);
      await call(DELETE, 'DELETE', at(servicePort, name));
    }
  });

  it('opens nothing where the login would not reach', async () => {
    await start();
    for (const origin of ['http://192.0.2.7:3457', 'https://tunnel.example', 'http://machine.example.ts.net', '']) {
      expect((await call(POST, 'POST', at(servicePort), origin)).body).toMatchObject({ ports: [], failure: 'otherAddress' });
    }
    await call(POST, 'POST', at(servicePort));
    expect((await call(POST, 'POST', at(servicePort), 'https://tunnel.example')).body.failure).toBe('otherAddress');
  });

  it('drops a port whose Tailscale rule ended', async () => {
    await start();
    await call(POST, 'POST', at(servicePort));
    await writeFile(join(directory, 'stop'), '');
    await vi.waitFor(async () => expect((await call(GET, 'GET')).body.ports).toEqual([]), { timeout: 5000 });
  });

  it('says why a port stays closed, without touching Tailscale when it need not', async () => {
    await start({ port: servicePort });
    expect((await call(POST, 'POST', at(servicePort))).body.failure).toBe('cockpit');
    for (const body of [at(0), at(65_536), at(1.5), at('80'), at(null), at(80, 'example.org'), at(80, '127.0.0.999'), at(80, null), null]) {
      expect((await call(POST, 'POST', body)).status).toBe(400);
    }
    await start({ hasToken: false });
    expect((await call(POST, 'POST', at(servicePort))).body.failure).toBe('token');
    await start();
    const gone = createServer();
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve));
    const gonePort = (gone.address() as AddressInfo).port;
    await new Promise((resolve) => gone.close(resolve));
    expect((await call(POST, 'POST', at(gonePort))).body.failure).toBe('notListening');
    expect(inspect).not.toHaveBeenCalled();
    inspect.mockReturnValue(Effect.fail(new TailscaleError({ state: 'notConnected' })));
    expect((await call(POST, 'POST', at(servicePort))).body).toEqual({ ports: [], failure: 'notConnected' });
  });

  it('keeps the service\'s port number unless it is taken or meant for Cockpit', () => {
    expect(selectOpenedPort(null, 5173, 3457)).toBe(5173);
    expect(selectOpenedPort({ TCP: { '5173': {} } }, 5173, 3457)).toBe(15173);
    expect(selectOpenedPort(null, 8443, 3457)).toBe(18443);
    expect(selectOpenedPort({ TCP: { '60000': {} } }, 60000, 3457)).toBe(50000);
    expect(selectOpenedPort({ TCP: { '60000': {}, '50000': {}, '40000': {} } }, 60000, 3457)).toBeUndefined();
  });
});
