import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { acquireLocalUpdate, applyStagedPackage, discardStagedPackage, installBlocker, installedBuild, installPrefix, markStagedPackage, readStagedPackage, registerLocalUpdatePeer, stagedPackagePaths, supervisingUnit } from './update-control.mjs';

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

async function makePackage(root, build, modules) {
  await mkdir(join(root, '.next-prod'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  await writeFile(join(root, '.next-prod', 'BUILD_ID'), build);
  if (modules) {
    await mkdir(join(root, 'node_modules'));
    await writeFile(join(root, 'node_modules', 'owner'), modules);
  }
}

async function withStage(reuseModules, check) {
  const scope = await mkdtemp(join(tmpdir(), 'cockpit-staged-'));
  const root = join(scope, 'cockpit');
  const owner = () => readFile(join(root, 'node_modules', 'owner'), 'utf8');
  try {
    await makePackage(root, 'old', 'old');
    await makePackage(stagedPackagePaths(root).package, 'new', reuseModules ? null : 'new');
    markStagedPackage(root, { reuseModules });
    await check(root, owner);
  } finally {
    await rm(scope, { recursive: true, force: true });
  }
}

it.each([[true, 'old'], [false, 'new']])('swaps a staged package in and back out (reuse modules: %s)', (reuse, modules) =>
  withStage(reuse, async (root, owner) => {
    const undo = await applyStagedPackage(root);
    expect(installedBuild(root)).toBe('1.0.0:new');
    expect(await owner()).toBe(modules);
    await undo();
    expect(installedBuild(root)).toBe('1.0.0:old');
    expect(await owner()).toBe('old');
    expect(await applyStagedPackage(root)).toBeTypeOf('function');
    discardStagedPackage(root)();
    expect(await readdir(dirname(root))).toEqual(['cockpit']);
    expect(installedBuild(root)).toBe('1.0.0:new');
    expect(await owner()).toBe(modules);
  }));

it('leaves the old package in place when the swap fails halfway', () => withStage(true, async (root, owner) => {
  await rm(join(root, 'node_modules'), { recursive: true });
  await expect(applyStagedPackage(root)).rejects.toThrow();
  expect(installedBuild(root)).toBe('1.0.0:old');
  await expect(owner()).rejects.toThrow();
}));

it('ignores a stage made for a build that has been replaced since', () => withStage(true, async (root) => {
  await writeFile(join(root, '.next-prod', 'BUILD_ID'), 'updated');
  expect(readStagedPackage(root)).toBeNull();
  expect(await applyStagedPackage(root)).toBeNull();
  expect(installedBuild(root)).toBe('1.0.0:updated');
}));
