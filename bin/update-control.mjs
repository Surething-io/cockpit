// Shared by the application, CLI, and both out-of-process update modes.
// Keep this module portable and safe to copy out with the local updater.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { acquireInstanceLock } from './instanceLock.mjs';

export const UPDATE_PROTOCOL = 2;
export const MANAGED_PACKAGE_PATH = join('lib', 'node_modules', '@surething', 'cockpit');
export const UPDATE_WAIT_MS = 15 * 60_000;
const RESTART_WAIT_MS = 70_000;

export function resolveCockpitHome(value = process.env.COCKPIT_HOME) {
  return value ? resolve(value.replace(/^~(?=$|\/)/, homedir())) : join(homedir(), '.cockpit');
}

export function canonicalPath(path) {
  try { return realpathSync(path); } catch { return resolve(path); }
}

export function managedInstallRoot(installRoot) {
  const path = canonicalPath(installRoot);
  const release = resolve(path, '../../../..');
  const releases = dirname(release);
  // The managed layout is reserved, even if its updater is stopped or current
  // is missing. Falling back to global npm in that case is unsafe.
  return basename(releases) === 'releases' && path === join(release, MANAGED_PACKAGE_PATH)
    ? dirname(releases) : undefined;
}

export function canRestartInPlace(env = process.env) {
  return env.COCKPIT_ENV !== 'dev' && Boolean(env.COCKPIT_ROOT) && !managedInstallRoot(env.COCKPIT_ROOT);
}

export function managedControlSocket(root) {
  return join(root, '.update-control', 'socket');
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

export function requestManagedUpdate(root, home, origin) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ home, origin });
    const req = request({
      socketPath: managedControlSocket(root), path: '/api/update', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(5_000),
    }, async (response) => {
      try {
        let data = '';
        for await (const chunk of response.setEncoding('utf8')) data += chunk;
        resolve({ status: response.statusCode ?? 502, body: JSON.parse(data) });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end(body);
  });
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
    await sleep(250);
  } while (performance.now() < deadline);
  throw new Error('Cockpit did not become healthy at the expected build');
}
