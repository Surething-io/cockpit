// Shared by the application, the CLI and the out-of-process updater.
// Keep this module portable and safe to copy out with the local updater.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { acquireInstanceLock } from './instanceLock.mjs';

const PACKAGE_SUFFIX = join('node_modules', '@surething', 'cockpit');
export const UPDATE_WAIT_MS = 15 * 60_000;
const RESTART_WAIT_MS = 70_000;

export function resolveCockpitHome(value = process.env.COCKPIT_HOME) {
  return value ? resolve(value.replace(/^~(?=$|\/)/, homedir())) : join(homedir(), '.cockpit');
}

export function canonicalPath(path) {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/**
 * Where npm must install to replace this very installation, or undefined for a
 * layout that is not a global npm install (`npm link`). npm's own default can
 * point elsewhere, and the update would then leave the running copy untouched.
 */
export function installPrefix(root, platform = process.platform) {
  const path = canonicalPath(root);
  const suffix = platform === 'win32' ? PACKAGE_SUFFIX : join('lib', PACKAGE_SUFFIX);
  return path.endsWith(sep + suffix) ? path.slice(0, -suffix.length - 1) || sep : undefined;
}

/**
 * The systemd service whose main process is this server, or undefined. Stopping
 * that process stops the unit, and systemd then kills everything left in it, an
 * updater included. A server merely started from a shell inside some service
 * (`cockpit start`) is not the main process and is not affected.
 */
export async function supervisingUnit({
  run = promisify(execFile), pid = process.pid, ppid = process.ppid,
  readCgroup = () => readFileSync('/proc/self/cgroup', 'utf8'),
} = {}) {
  let cgroup;
  try { cgroup = readCgroup(); } catch { return undefined; }
  const path = /^(?:0::|\d+:name=systemd:)(\/.*\.service)$/m.exec(cgroup)?.[1];
  if (!path) return undefined;
  const name = basename(path);
  const user = /\/user@\d+\.service\/./.test(path);
  try {
    const { stdout } = await run('systemctl', [
      ...(user ? ['--user'] : []), 'show', '--property=MainPID', '--value', '--', name,
    ], { timeout: 5_000 });
    // `cockpit` in the foreground is the main process and runs the server as its child.
    if (![pid, ppid].includes(Number(stdout.trim()))) return undefined;
  } catch { /* Unknown: assume the unit is ours rather than risk a server that never returns. */ }
  return { name, user };
}

/** Why npm could not replace this installation, checked while the server still runs. */
export function installBlocker(root) {
  try {
    // npm renames the package within its scope directory.
    accessSync(dirname(canonicalPath(root)), constants.W_OK);
    accessSync(canonicalPath(root), constants.W_OK);
    return undefined;
  } catch {
    return `This account cannot write to ${root}, so Cockpit cannot update itself. Update it with the account that installed it.`;
  }
}

/** Whether /api/restart can bring this server back: not from source, nor as a system service. */
export async function canRestartInPlace(env = process.env) {
  if (env.COCKPIT_ENV === 'dev' || !env.COCKPIT_ROOT) return false;
  const unit = await supervisingUnit();
  return !unit || unit.user;
}

function localControlDirectory(root) {
  const uid = process.getuid?.();
  const account = uid ?? createHash('sha256').update(homedir()).digest('hex').slice(0, 16);
  const directory = join(process.platform === 'win32' ? tmpdir() : '/tmp', `cockpit-update-${account}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const attributes = lstatSync(directory);
  if (!attributes.isDirectory() || (uid !== undefined && (attributes.uid !== uid || (attributes.mode & 0o077)))) {
    throw new Error('The update lock directory must be private to this account');
  }
  const install = join(directory, createHash('sha256').update(canonicalPath(root)).digest('hex'));
  mkdirSync(install, { recursive: true });
  return install;
}

function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// Publish the live server before checking the lock. An updater acquires the
// same lock before scanning the leases, so one side always sees the other.
export function registerLocalUpdatePeer(root) {
  const directory = localControlDirectory(root);
  const peer = join(directory, `server-${process.pid}`);
  const release = () => rmSync(peer, { force: true });
  writeFileSync(peer, '', { mode: 0o600 });
  try {
    const lock = JSON.parse(readFileSync(join(directory, 'server.lock'), 'utf8'));
    if (isAlive(lock.pid) && String(lock.pid) !== process.env.COCKPIT_UPDATE_PARENT) {
      throw new Error('Cockpit is updating this installation');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') { release(); throw error; }
  }
  return release;
}

export function acquireLocalUpdate(root, serverPid) {
  const directory = localControlDirectory(root);
  const lock = acquireInstanceLock(directory);
  if (!lock.ok) return { ok: false, reason: 'An update or restart is already running.' };
  try {
    for (const name of readdirSync(directory)) {
      const pid = Number(/^server-(\d+)$/.exec(name)?.[1]);
      if (!pid || pid === serverPid) continue;
      if (isAlive(pid)) {
        lock.release();
        return { ok: false, reason: 'Another Cockpit instance uses this installation. Stop it before updating.' };
      }
      rmSync(join(directory, name), { force: true });
    }
    return lock;
  } catch (error) {
    lock.release();
    throw error;
  }
}

export const updatePaths = (home) => ({
  statePath: join(home, 'update-state.json'), logPath: join(home, 'logs', 'updater.log'),
});

const jobDirectory = (home) => join(home, 'update-jobs');
export const validUpdateId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);
export const updateStateFile = (home, id) => id
  ? join(jobDirectory(home), `${id}.json`) : updatePaths(home).statePath;

export function stageLocalUpdater(root, home) {
  const directory = join(home, 'updater');
  mkdirSync(directory, { recursive: true });
  const staged = mkdtempSync(join(directory, 'run-'));
  for (const file of ['updater.mjs', 'update-control.mjs', 'instanceLock.mjs']) {
    copyFileSync(join(root, 'bin', file), join(staged, file));
  }
  return join(staged, 'updater.mjs');
}

export function readUpdateState(home, id) {
  if (id && !validUpdateId(id)) return null;
  try { return JSON.parse(readFileSync(updateStateFile(home, id), 'utf8')); } catch { return null; }
}

export function updateJob(from, updateId = randomUUID(), mode = 'update') {
  const startedAt = Date.now();
  const wait = mode === 'restart' ? RESTART_WAIT_MS : UPDATE_WAIT_MS;
  return { updateId, startedAt, deadlineAt: startedAt + wait, from };
}

export function createUpdateRecord(home, job, onError, publishLatest = true) {
  const previous = readUpdateState(home);
  const prevInstallMs = previous?.installMs || previous?.prevInstallMs || null;
  const directory = jobDirectory(home);
  const files = publishLatest && job.mode !== 'restart' ? [updatePaths(home).statePath] : [];
  if (validUpdateId(job.updateId)) {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      files.unshift(updateStateFile(home, job.updateId));
      for (const name of readdirSync(directory)) {
        if (!name.endsWith('.json')) continue;
        const file = join(directory, name);
        if (Date.now() - statSync(file).mtimeMs > 86_400_000) rmSync(file, { force: true });
      }
    } catch (error) { onError(error); }
  }
  let current = { ...job, prevInstallMs };
  return {
    get state() { return current; },
    write(patch) {
      current = { ...current, ...patch };
      const json = JSON.stringify(current);
      for (const file of files) {
        const temporary = `${file}.${randomUUID()}`;
        try {
          writeFileSync(temporary, json, { flag: 'wx', mode: 0o600 });
          renameSync(temporary, file);
        } catch (error) {
          onError(error);
        } finally {
          try { rmSync(temporary, { force: true }); } catch (error) { onError(error); }
        }
      }
    },
  };
}

// Probe the candidate's own package every time. npm can replace it in place
// during repair or rollback, so a resident import could use stale resolution.
export async function checkUpdateBinaries(root, node = process.execPath) {
  const script = `import { pathToFileURL } from 'node:url';
    const { missingAgentBinaries } = await import(pathToFileURL(process.argv[1]).href);
    console.log(JSON.stringify(missingAgentBinaries()));`;
  const { stdout } = await promisify(execFile)(node, [
    '--no-global-search-paths', '--input-type=module', '-e', script, join(root, 'scripts/agentBinaries.mjs'),
  ], { timeout: 10_000, windowsHide: true, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' } });
  return JSON.parse(stdout);
}

// Check the remote gate as well as liveness. A loopback-only probe would
// also pass on a server that accidentally lost its credentials.
export async function authenticatedUpdateHealth(probe, token, headers = {}) {
  let probeHeaders = headers;
  if (token) {
    const forwarded = { 'X-Forwarded-For': '203.0.113.1', ...headers };
    if ((await probe(forwarded)).status !== 401) return null;
    probeHeaders = { ...forwarded, Authorization: `Bearer ${token}` };
  }
  const result = await probe(probeHeaders);
  return result.status === 200 ? result.health : null;
}

export function supportsAccessHandoff(metadata) {
  return metadata?.cockpitAccessHandoff === 1;
}

export async function waitForUpdateHealth(probe, { version, buildId, previousPid, pid, home }, timeout = 28_000) {
  const deadline = performance.now() + timeout;
  do {
    const health = await probe().catch(() => null);
    if (health?.app === 'cockpit' && health.version === version
        && (!buildId || health.buildId === buildId)
        && (!home || (typeof health.home === 'string' && canonicalPath(health.home) === canonicalPath(home)))
        && (!pid || health.pid === pid)
        && (!previousPid || (health.pid && health.pid !== previousPid))) return health;
    if (pid && !isAlive(pid)) throw new Error('Cockpit exited while starting; see server.log');
    await sleep(250);
  } while (performance.now() < deadline);
  throw new Error('Cockpit did not become healthy at the expected build');
}

// A package staged beside the installed one by scripts/install-local.mjs. The
// next restart swaps it in, so a server is only down for a few renames.
export function stagedPackagePaths(root) {
  const scope = dirname(canonicalPath(root));
  const directory = join(scope, '.cockpit-staged');
  return {
    directory,
    package: join(directory, 'package'),
    marker: join(directory, 'ready.json'),
    previous: join(scope, '.cockpit-previous'),
  };
}

/** Which build sits at `root`: a rebuild of the same version is a different one. */
export function installedBuild(root) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const buildId = readFileSync(join(root, '.next-prod', 'BUILD_ID'), 'utf8').trim();
  return `${version}:${buildId}`;
}

/**
 * Written last: its presence marks the stage complete. It names the build it
 * replaces, so a stage left behind cannot undo an update installed since.
 */
export function markStagedPackage(root, { reuseModules }) {
  const staged = stagedPackagePaths(root);
  writeFileSync(staged.marker, JSON.stringify({ replaces: installedBuild(root), reuseModules }));
}

/** The complete stage meant for the build now at `root`, or null. */
export function readStagedPackage(root) {
  const staged = stagedPackagePaths(root);
  try {
    const { replaces, reuseModules } = JSON.parse(readFileSync(staged.marker, 'utf8'));
    if (replaces !== installedBuild(root)) return null;
    installedBuild(staged.package); // throws when the stage is incomplete
    return { ...staged, reuseModules: reuseModules === true };
  } catch {
    return null;
  }
}

// Windows refuses a rename while a scanner or a just-exited process holds a file.
async function renameWhenFree(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return renameSync(from, to); } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await sleep(250);
    }
  }
}

/**
 * Put the staged package at `root`, and return what puts the old one back.
 * With unchanged dependencies the old node_modules moves over instead of being
 * installed again. The old package stays until `discardStagedPackage`.
 */
export async function applyStagedPackage(root) {
  const staged = readStagedPackage(root);
  if (!staged) return null;
  const target = canonicalPath(root);
  const moves = [
    [target, staged.previous],
    [staged.package, target],
    ...(staged.reuseModules ? [[join(staged.previous, 'node_modules'), join(target, 'node_modules')]] : []),
  ];
  rmSync(staged.previous, { recursive: true, force: true });
  const done = [];
  const undo = async () => {
    while (done.length) {
      const [from, to] = done.at(-1);
      await renameWhenFree(to, from);
      done.pop();
    }
  };
  try {
    for (const move of moves) {
      await renameWhenFree(...move);
      done.push(move);
    }
  } catch (error) {
    await undo();
    throw error;
  }
  return undo;
}

/**
 * Drop the stage and the replaced package. Call it under the install lock and
 * the returned function after releasing it: deleting an old node_modules takes
 * seconds, which would otherwise refuse the next restart.
 */
export function discardStagedPackage(root) {
  const staged = stagedPackagePaths(root);
  const scope = dirname(staged.directory);
  for (const path of [staged.directory, staged.previous]) {
    try { renameSync(path, join(scope, `.cockpit-trash-${randomUUID()}`)); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return () => {
    let names = [];
    try { names = readdirSync(scope); } catch { /* nothing was installed */ }
    // Includes what an interrupted run left behind.
    for (const name of names) {
      if (name.startsWith('.cockpit-trash-')) rmSync(join(scope, name), { recursive: true, force: true });
    }
  };
}

/** What npm would run after an install: browser host, extension copy, native binaries. */
export async function runPostinstall(root) {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(root, 'bin', 'postinstall.mjs')], {
    cwd: root, timeout: 60_000, windowsHide: true,
  });
  return `${stdout}${stderr}`.trim();
}

/** Live servers running from the installation at `root`. */
export function localUpdatePeers(root) {
  return readdirSync(localControlDirectory(root))
    .map((name) => Number(/^server-(\d+)$/.exec(name)?.[1]))
    .filter((pid) => pid && isAlive(pid));
}
