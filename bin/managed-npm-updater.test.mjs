import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { createManagedUpdater } from './managed-npm-updater.mjs';
import { acquireLocalUpdate, canonicalPath, MANAGED_PACKAGE_PATH, managedInstallRoot, registerLocalUpdatePeer, requestManagedUpdate } from './update-control.mjs';

it('checks the public origin and preserves the host and client IP for Cockpit authentication', async () => {
  const data = await mkdtemp(join(tmpdir(), 'cockpit-managed-auth-'));
  const host = 'cockpit.example.com';
  const origin = `https://${host}`;
  const source = '192.0.2.10';
  const servers = [];
  const health = vi.fn((req, res) => res.writeHead(429, { 'Retry-After': '17' }).end());
  const fetchRelease = vi.fn();
  async function listen(server) {
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  }

  try {
    const appPort = await listen(createServer(health));
    const { server } = await createManagedUpdater({
      COCKPIT_HOME: data,
      COCKPIT_UPDATE_ORIGIN: origin,
      COCKPIT_TOKEN: 'managed-updater-test-token-01234567',
      COCKPIT_APP_PORT: String(appPort),
    }, { fetch: fetchRelease });
    const port = await listen(server);
    function post(overrides) {
      return new Promise((resolve, reject) => {
        request({
          host: '127.0.0.1', port, method: 'POST', path: '/api/update',
          headers: { Host: host, Origin: origin, 'X-Forwarded-For': source, 'X-Forwarded-Proto': 'https', ...overrides },
        }, (response) => {
          response.resume();
          resolve({ status: response.statusCode, retryAfter: response.headers['retry-after'] });
        }).on('error', reject).end();
      });
    }

    expect((await post({ Origin: 'https://other.example.com' })).status).toBe(403);
    expect(health).not.toHaveBeenCalled();
    expect(await post({ Authorization: 'Bearer test' })).toEqual({ status: 429, retryAfter: '17' });
    const [[forwarded]] = health.mock.calls;
    expect(forwarded.url).toBe('/api/health');
    expect(forwarded.headers).toMatchObject({
      host, authorization: 'Bearer test', 'x-forwarded-for': source, 'x-forwarded-proto': 'https',
    });
    expect(fetchRelease).not.toHaveBeenCalled();
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    })));
    await rm(data, { force: true, recursive: true });
  }
});

it('refuses to update a local installation while another instance uses it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cockpit-update-peer-'));
  const unregister = registerLocalUpdatePeer(root);
  try {
    expect(acquireLocalUpdate(root, 0)).toMatchObject({ ok: false, reason: expect.stringContaining('Another Cockpit instance') });
    const update = acquireLocalUpdate(root, process.pid);
    expect(update.ok).toBe(true);
    try {
      expect(acquireLocalUpdate(root, process.pid)).toMatchObject({ ok: false });
    } finally {
      update.release();
    }
  } finally {
    unregister();
    await rm(root, { recursive: true, force: true });
  }
});

// Managed installs run only under systemd: the control channel is a unix
// socket file, which Windows' net.listen() cannot bind (it wants a named pipe).
it.skipIf(process.platform === 'win32')('accepts a managed CLI request while Cockpit is stopped and records an up-to-date job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cockpit-up-'));
  const data = join(root, 'data');
  const release = join(root, 'releases', '1.1.9-original');
  const packageRoot = join(release, MANAGED_PACKAGE_PATH);
  let control;
  try {
    await mkdir(packageRoot, { recursive: true });
    // canonicalPath, not fs/promises realpath: on Windows the latter expands 8.3
    // short names (RUNNER~1) that realpathSync keeps, so the two never match.
    expect(managedInstallRoot(packageRoot)).toBe(canonicalPath(root));
    expect(managedInstallRoot(join(root, 'normal', MANAGED_PACKAGE_PATH))).toBeUndefined();
    await writeFile(join(packageRoot, 'package.json'), '{"version":"1.1.9"}');
    await symlink(release, join(root, 'current'));
    const run = vi.fn();
    const registry = vi.fn(async () => Response.json({
      name: '@surething/cockpit', version: '1.1.9',
      dist: {
        tarball: 'https://registry.npmjs.org/@surething/cockpit/-/cockpit-1.1.9.tgz',
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      },
    }));
    const updater = await createManagedUpdater({
      COCKPIT_INSTALL_BASE: root, COCKPIT_HOME: data,
      COCKPIT_UPDATE_ORIGIN: 'https://cockpit.example.com',
      COCKPIT_TOKEN: 'managed-updater-test-token-01234567',
    }, { fetch: registry, run });
    control = updater.control;
    await mkdir(dirname(updater.socket), { mode: 0o700 });
    control.listen(updater.socket);
    await once(control, 'listening');
    expect((await requestManagedUpdate(root, join(root, 'other'))).status).toBe(409);
    expect((await requestManagedUpdate(root, data, 'https://other.example.com')).status).toBe(403);
    expect(registry).not.toHaveBeenCalled();

    const accepted = await requestManagedUpdate(root);
    expect(accepted.status).toBe(202);
    let record;
    for (let attempt = 0; attempt < 20; ++attempt) {
      record = JSON.parse(await readFile(accepted.body.statePath, 'utf8'));
      if (record.phase === 'done') break;
      await sleep(10);
    }
    expect(record).toMatchObject({
      updateId: accepted.body.updateId, phase: 'done', unchanged: true, installed: '1.1.9',
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    if (control?.listening) await new Promise((resolve) => control.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
