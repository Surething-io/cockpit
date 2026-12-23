import { chmod, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { acquireLocalUpdate, installBlocker, installPrefix, registerLocalUpdatePeer, supervisingUnit } from './update-control.mjs';

const USER = '/user.slice/user-1000.slice/user@1000.service/app.slice/opencockpit.service';
const find = (path, mainPid, prefix = '0::') => {
  const run = vi.fn(async () => {
    if (mainPid === undefined) throw new Error('no bus');
    return { stdout: `${mainPid}\n` };
  });
  return supervisingUnit({ run, pid: 200, ppid: 100, readCgroup: () => `${prefix}${path}\n` });
};

it('finds the service that would take the updater down with the server', async () => {
  const user = { name: 'opencockpit.service', user: true };
  expect(await find(USER, 200)).toEqual(user);
  // The `cockpit` command is the main process, the server its child.
  expect(await find(USER, 100)).toEqual(user);
  expect(await find('/system.slice/opencockpit.service', 100)).toEqual({ ...user, user: false });
  expect(await find('/system.slice/opencockpit.service', 100, '1:name=systemd:')).toEqual({ ...user, user: false });
  // Unknown counts as supervised: refusing beats a server that never returns.
  expect(await find(USER, undefined)).toEqual(user);
});

it('ignores a server that is not the main process of a service', async () => {
  expect(await find('/system.slice/code-server.service', 42)).toBeUndefined();
  expect(await find('/user.slice/user-1000.slice/session-3.scope', 100)).toBeUndefined();
  expect(await find('/user.slice/user-1000.slice/user@1000.service/app.slice/term.scope', 100)).toBeUndefined();
  expect(await supervisingUnit({ readCgroup: () => { throw new Error('ENOENT'); } })).toBeUndefined();
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports an install directory this account cannot replace', async () => {
  const scope = await mkdtemp(join(tmpdir(), 'cockpit-scope-'));
  const root = join(scope, 'cockpit');
  try {
    await mkdir(root);
    expect(installBlocker(root)).toBeUndefined();
    await chmod(scope, 0o555);
    expect(installBlocker(root)).toContain('cannot write');
  } finally {
    await chmod(scope, 0o755);
    await rm(scope, { recursive: true, force: true });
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

it('installs over the running copy, wherever npm would put it by default', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'cockpit-prefix-')));
  try {
    const posix = join(base, 'lib', 'node_modules', '@surething', 'cockpit');
    expect(installPrefix(posix, 'linux')).toBe(base);
    expect(installPrefix(join(base, 'node_modules', '@surething', 'cockpit'), 'win32')).toBe(base);
    // A linked source tree is not npm's to replace by prefix.
    expect(installPrefix(join(base, 'src', 'cockpit'), 'linux')).toBeUndefined();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
