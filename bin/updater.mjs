// Out-of-process updater. Started detached by POST /api/update, runs while the
// server is down, and brings it back up afterwards.
//
// SELF-CONTAINED BY REQUIREMENT — only import modules also copied out by processHandoff.ts.
// This script is copied out to <cockpitHome>/updater/ before being run, because
// `npm i -g` replaces the whole install directory underneath it. A script
// running from that directory, or importing anything inside it, can vanish
// mid-execution. The copied files use only Node builtins.
//
// Why an external process at all: a process cannot reinstall the package it is
// running from. On Windows that is a hard block (node-pty's pty.node/conpty.node
// are dlopen'd, so the files are locked and the install fails outright); on
// POSIX it "works" only until the server lazily imports a chunk that npm has
// already deleted. So: server exits -> updater installs -> updater respawns it.
//
// The environment is inherited through this whole chain. That is what preserves
// COCKPIT_TOKEN, PORT, COCKPIT_HOST and COCKPIT_HOME across the restart —
// losing the token would silently turn a tunnel-exposed instance into an open
// one, so it must never be re-derived from defaults.
import { execFile, spawn, spawnSync } from 'child_process';
import { appendFileSync, mkdirSync, openSync, readFileSync, rmSync } from 'fs';
import { createServer } from 'http';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { acquireLocalUpdate, applyStagedPackage, authenticatedUpdateHealth, canonicalPath, checkUpdateBinaries, createUpdateRecord, discardStagedPackage, installPrefix, runPostinstall, supportsAccessHandoff, updateJob, updatePaths, waitForUpdateHealth } from './update-control.mjs';

// Consume before starting npm or any other process. Only a compatible
// replacement receives the private Settings credential.
const settingsToken = process.env.COCKPIT_HANDOFF_TOKEN;
delete process.env.COCKPIT_HANDOFF_TOKEN;
const expectedToken = process.env.COCKPIT_TOKEN || settingsToken;


const PKG = '@surething/cockpit';
const isWindows = process.platform === 'win32';
const EXIT_WAIT_MS = 30_000;
const POLL_MS = 250;
// Hold the status port briefly after the terminal state is written so a client
// polling at ~1s can still read it. The replacement server binds the MAIN port,
// never this one, so lingering here races nothing.
const TERMINAL_LINGER_MS = 3_000;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const serverPid = Number(arg('pid', '0'));
const installRoot = arg('root');
const cockpitHome = arg('home');
const fromVersion = arg('from', 'unknown');
const target = arg('to', 'latest');
// Allocated by /api/update (bind :0, close, hand the number over) and echoed to
// the browser in the same response. Absent => no live channel, and the UI falls
// back to a local timer; nothing here treats that as an error.
const statusPort = Number(arg('status-port', '0')) || 0;

// The user-level systemd service that runs the server, when one does. The service
// manager then stops and starts it, so its restart policy keeps applying.
const unit = arg('unit');
const systemctl = (action) => promisify(execFile)('systemctl', ['--user', action, '--', unit], { timeout: 100_000 });

// A restart reuses the same detached handoff without an npm install.
const restartOnly = process.argv.includes('--restart-only');
const offline = process.argv.includes('--offline');

if (!installRoot || !cockpitHome) {
  console.error('updater: --root and --home are required');
  process.exit(2);
}

const { logPath } = updatePaths(cockpitHome);

function log(line) {
  const stamped = `[${new Date().toISOString()}] ${line}\n`;
  try {
    appendFileSync(logPath, stamped);
  } catch { /* logging must never abort an update */ }
}

const mode = restartOnly ? 'restart' : 'update';
const job = { ...updateJob(fromVersion, arg('update-id', undefined) ?? undefined, mode), mode, target, pid: process.pid };
const recordError = (error) => log(`Could not record update status: ${error.message}`);
let record;
const writeState = (patch) => record?.write(patch);

/**
 * Serve the live update state to the browser while the server is down.
 *
 * MUST bind 127.0.0.1 explicitly. Omitting the host makes Node listen on
 * `::`/0.0.0.0, which is the one thing that trips the macOS/Windows firewall
 * prompt — and it would publish update state to the LAN. Loopback-only
 * listeners are not filtered by either OS firewall.
 *
 * Every failure here is silent by design: this is a progress nicety, and an
 * update must never fail because a port could not be bound.
 */
let statusServer = null;

function startStatusServer() {
  if (!statusPort) return;
  try {
    const srv = createServer((req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        // The page is served from localhost:<main port>; this is a different
        // origin. Loopback-bound and read-only, so * is not a widening.
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(record.state));
    });
    srv.on('error', (e) => log(`status server unavailable: ${e.message}`));
    srv.listen(statusPort, '127.0.0.1', () => log(`status server on 127.0.0.1:${statusPort}`));
    statusServer = srv;
  } catch (e) {
    log(`status server failed to start: ${e.message}`);
  }
}

/** Linger, release the port, exit. Every exit path goes through here. */
async function finish(code) {
  if (statusServer) {
    await sleep(TERMINAL_LINGER_MS);
    try {
      statusServer.closeAllConnections?.();
      statusServer.close();
    } catch { /* exiting anyway */ }
  }
  const staged = dirname(fileURLToPath(import.meta.url));
  if (basename(staged).startsWith('run-') && canonicalPath(dirname(staged)) === canonicalPath(join(cockpitHome, 'updater'))) {
    try { rmSync(staged, { recursive: true, force: true }); } catch { /* cleanup is best effort */ }
  }
  process.exit(code);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const missingAgentBinaries = () => checkUpdateBinaries(installRoot);

function readInstalledMetadata() {
  try {
    return JSON.parse(readFileSync(join(installRoot, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

const readInstalledVersion = () => readInstalledMetadata()?.version;

/**
 * Run npm and resolve with the outcome.
 *
 * Deliberately async (was spawnSync): spawnSync blocks this process's event
 * loop for the entire install, which is exactly the window the status server
 * has to answer in. With spawnSync the socket would accept connections into the
 * kernel backlog and reply to none of them.
 *
 * Output is drained as it arrives rather than after exit — an undrained pipe
 * fills its buffer and deadlocks npm.
 */
function runNpm(command) {
  const prefix = installPrefix(installRoot);
  const args = prefix ? [...command, '--prefix', isWindows ? `"${prefix}"` : prefix] : command;
  log(`npm ${args.join(' ')}`);
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child;
    try {
      child = spawn('npm', args, {
        // Windows npm is npm.cmd; Node >=18.20/20.12 refuses to spawn .cmd
        // without a shell (CVE-2024-27980).
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      log(`npm failed to launch: ${e.message}`);
      done({ ok: false, reason: `could not run npm: ${e.message}` });
      return;
    }

    let out = '';
    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');
    child.stdout?.on('data', (d) => { out += d; });
    child.stderr?.on('data', (d) => { out += d; });

    child.on('error', (e) => {
      log(`npm failed to launch: ${e.message}`);
      done({ ok: false, reason: `could not run npm: ${e.message}` });
    });
    child.on('close', (code) => {
      if (out.trim()) log(out.trim());
      done(code === 0 ? { ok: true } : { ok: false, reason: `npm exited ${code}` });
    });
  });
}

/**
 * Restart the server.
 *
 * Always detached, even when the old instance ran in the foreground: the
 * terminal that owned it has already returned to its shell by the time we get
 * here, so there is nothing to hand it back to. The UI states this outright
 * before starting, rather than silently changing how the user stops cockpit.
 */
// Inline copy of heapArgs() in bin/heapLimit.mjs — this script must stay
// self-contained (see the header). Keep the two in step.
function heapArgs(env = process.env) {
  if (/--max-old-space-size/.test(env.NODE_OPTIONS ?? '')) return [];
  const override = Number(env.COCKPIT_MAX_HEAP_MB);
  return override > 0 ? [`--max-old-space-size=${Math.floor(override)}`] : [];
}

let replacementPid;
let updateLock;
// A server started by systemd does not get COCKPIT_UPDATE_PARENT from us, and it
// refuses to boot while an update holds the lock. So the lock is let go for the
// start and taken back once that server is stopped again.
let lockLent = false;

async function startUnit(version) {
  if (readInstalledVersion() !== version) {
    log('The installed version is not the requested one');
    return false;
  }
  updateLock.release();
  lockLent = true;
  try {
    await systemctl('reset-failed').catch(() => {});
    await systemctl('start');
    log(`started ${unit}`);
    return true;
  } catch (error) {
    log(`failed to start ${unit}: ${error.message}`);
    await stopReplacement();
    return false;
  }
}

async function stopReplacement() {
  if (unit) {
    await systemctl('stop');
    if (!lockLent) return;
    const lock = acquireLocalUpdate(installRoot, 0);
    if (!lock.ok) throw new Error(lock.reason);
    updateLock = lock;
    lockLent = false;
    return;
  }
  if (!replacementPid || !pidAlive(replacementPid)) return;
  try { process.kill(replacementPid, 'SIGTERM'); } catch { /* already stopped */ }
  const deadline = Date.now() + 5_000;
  while (pidAlive(replacementPid) && Date.now() < deadline) await sleep(POLL_MS);
  if (pidAlive(replacementPid)) throw new Error('The replacement is still running; could not roll back safely');
}

function startServer(version) {
  const metadata = readInstalledMetadata();
  if (metadata?.version !== version || (settingsToken && !supportsAccessHandoff(metadata))) {
    log('Could not start a compatible replacement with the requested version and access configuration');
    return false;
  }
  try {
    mkdirSync(join(cockpitHome, 'logs'), { recursive: true });
    const fd = openSync(join(cockpitHome, 'logs', 'server.log'), 'a');
    const child = spawn(process.execPath, [...heapArgs(), 'server.mjs'], {
      cwd: installRoot,
      env: {
        ...process.env,
        COCKPIT_HOME: cockpitHome,
        COCKPIT_UPDATE_PARENT: String(process.pid),
        ...(settingsToken ? { COCKPIT_HANDOFF_TOKEN: settingsToken } : {}),
        // Inherited env carries the original PORT/token/host. Only the
        // supervision mode and the browser-opening behaviour change: the user
        // is already looking at the page that triggered this.
        COCKPIT_MANAGED: 'bare',
        COCKPIT_NO_OPEN: '1',
        COCKPIT_OPEN_PROJECT: '',
      },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
    });
    replacementPid = child.pid;
    child.on('error', (error) => log(`Failed to start Cockpit: ${error.message}`));
    child.unref();
    log(`server respawned, pid ${child.pid}`);
    return Boolean(replacementPid);
  } catch (e) {
    log(`failed to respawn server: ${e.message}`);
    return false;
  }
}

/** What the user has to run by hand if we cannot repair it ourselves. */
const MANUAL_FIX = `npm uninstall -g ${PKG} && npm install -g ${PKG}`;

/**
 * Make sure the agents' platform-specific native binaries survived the install.
 *
 * They ship as OPTIONAL dependencies, and npm skips them often enough during an
 * in-place `npm i -g` that cock-service.mjs guards the offline path the same
 * way. Nothing else notices: the install exits 0, the server comes back, and
 * chat dies at the first message with "Native CLI binary not found". This path
 * — the UI button — had no guard at all, so it reported "update complete" and
 * handed back a Cockpit that could not chat.
 *
 * Codex fails more quietly than Claude: rather than throwing, its engine falls
 * back to whatever `codex` is on PATH — an unpinned build the SDK was never
 * paired with. That is why both are checked here, not just Claude.
 *
 * Escalates deliberately. The clean uninstall is the only thing that reliably
 * makes npm refetch a skipped optional dep, but it DELETES a working install,
 * so it runs only after --force has failed. If the reinstall then fails we are
 * left with nothing, which is why the previous version is put back as a last
 * resort — and why the status port matters here: with no server, that card is
 * the only channel left to tell the user what to run.
 */
async function repairAgentBinaries() {
  let missing = await missingAgentBinaries();
  if (!missing.length) return { ok: true };

  log(`native ${missing.join(' and ')} binary missing after install — repairing`);
  writeState({ phase: 'repairing' });

  // Non-destructive first: --force re-reifies the tree without removing it.
  await runNpm(['install', '-g', `${PKG}@${target}`, '--include=optional', '--force']);
  if (!(await missingAgentBinaries()).length) {
    log('repaired with --force');
    return { ok: true };
  }

  log('still missing — clean uninstall + reinstall');
  await runNpm(['uninstall', '-g', PKG]);
  const reinstall = await runNpm(['install', '-g', `${PKG}@${target}`, '--include=optional']);
  if (!reinstall.ok) {
    log(`reinstall after uninstall FAILED (${reinstall.reason})`);
    return { ok: false, reason: `reinstall failed: ${reinstall.reason}` };
  }
  missing = await missingAgentBinaries();
  if (!missing.length) {
    log('repaired with uninstall + reinstall');
    return { ok: true };
  }
  return {
    ok: false,
    reason: `the native ${missing.join(' and ')} binary is still missing; ${missing.length > 1 ? 'those engines' : 'that engine'} will not work`,
  };
}

async function main() {
  mkdirSync(join(cockpitHome, 'logs'), { recursive: true });
  const lock = acquireLocalUpdate(installRoot, serverPid);
  record = createUpdateRecord(cockpitHome, job, recordError, lock.ok);
  if (!lock.ok) {
    writeState({ phase: 'failed', error: lock.reason, finishedAt: Date.now() });
    if (process.send) await new Promise((resolve) => process.send({ error: lock.reason }, resolve));
    await finish(1);
    return;
  }
  updateLock = lock;
  process.once('exit', () => updateLock.release());
  log(
    restartOnly
      ? `--- restart start (server pid ${serverPid}) ---`
      : `--- update start: ${fromVersion} -> ${target} (server pid ${serverPid}) ---`
  );
  writeState({ phase: 'waiting-for-exit' });
  // Up before the wait loop: the old server is still holding the main port for
  // ~300ms, so the browser can hand over to this channel without a visible gap.
  startStatusServer();
  if (process.send) await new Promise((resolve, reject) => {
    process.send({ ready: true }, (error) => error ? reject(error) : resolve());
  });

  // 1. Wait for the server to release the install directory.
  const deadline = Date.now() + EXIT_WAIT_MS;
  while (pidAlive(serverPid) && Date.now() < deadline) await sleep(POLL_MS);
  if (pidAlive(serverPid)) {
    log(`server ${serverPid} still alive after ${EXIT_WAIT_MS}ms — forcing`);
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(serverPid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(serverPid, 'SIGKILL');
      }
    } catch { /* already gone */ }
    await sleep(1000);
  }
  // Even though the server is gone: `Restart=always` would bring it back mid-install.
  if (unit) await systemctl('stop');
  // Windows needs a beat after exit for the loader to drop its handles on the
  // native .node files; installing too early fails with EPERM/EBUSY.
  if (process.platform === 'win32') await sleep(2000);

  // 2. Bring it back. A restart stops here — no npm install.
  if (restartOnly) return restart();

  const installStartedAt = Date.now();
  writeState({ phase: 'installing' });
  const install = await runNpm(['install', '-g', `${PKG}@${target}`, '--include=optional']);
  const installMs = install.ok ? Date.now() - installStartedAt : null;
  if (!install.ok) return rollback(install.reason);

  const repair = await repairAgentBinaries().catch((error) => ({ ok: false, reason: error.message }));
  if (!repair.ok) return rollback(repair.reason, MANUAL_FIX);
  const installed = readInstalledVersion();
  if (!installed) return rollback('The installed package version is unknown');
  if (!offline) {
    writeState({ phase: 'restarting', installed });
    const error = await launchAndVerify(installed);
    if (error) return rollback(error);
  }
  writeState({
    phase: 'done', installed, installMs, restarted: !offline,
    unchanged: installed === fromVersion, finishedAt: Date.now(),
  });
  log(`--- update complete: ${installed} ---`);
  await finish(0);
}

/**
 * Relaunch, first swapping in a package staged by `npm run install:local`. If
 * that one cannot be put in place or does not come up healthy, the old package
 * is put back and relaunched instead.
 */
async function restart() {
  writeState({ mode, phase: 'restarting' });
  let undo = null;
  let swapError = null;
  try {
    undo = await applyStagedPackage(installRoot);
  } catch (e) {
    swapError = `Could not swap in the staged package: ${e.message}`;
  }
  if (undo) {
    log(`swapped in the staged package ${readInstalledVersion()}`);
    await postinstall();
  }

  let error = swapError ?? await launchAndVerify(undo ? readInstalledVersion() : fromVersion);
  let restarted = !error;
  if (error && (undo || swapError)) {
    log(`${error} — bringing back the previous package`);
    if (undo) {
      await undo();
      await postinstall();
    }
    const recoveryError = await launchAndVerify(fromVersion);
    restarted = !recoveryError;
    if (recoveryError) error += `. Recovery: ${recoveryError}`;
  }
  writeState({
    mode, phase: error ? 'failed' : 'done', restarted, rolledBack: Boolean(error) && restarted, error,
    installed: readInstalledVersion(), finishedAt: Date.now(),
  });
  log(`--- restart ${error || 'complete'} ---`);
  // Also drops a stage that was not meant for this build.
  try {
    const deleteFiles = discardStagedPackage(installRoot);
    updateLock.release();
    deleteFiles();
  } catch (e) { log(`Could not remove the staged files: ${e.message}`); }
  await finish(error ? 1 : 0);
}

async function postinstall() {
  try {
    const output = await runPostinstall(installRoot);
    if (output) log(output);
  } catch (e) {
    log(`postinstall failed: ${e.message}`);
  }
}

async function launchAndVerify(version) {
  if (!version || !(unit ? await startUnit(version) : startServer(version))) {
    return 'The replacement could not start with a compatible version and access configuration';
  }

  let buildId;
  try { buildId = readFileSync(join(installRoot, '.next-prod', 'BUILD_ID'), 'utf8').trim(); } catch {}
  const host = process.env.COCKPIT_HOST;
  const address = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const port = process.env.PORT || process.env.COCKPIT_PORT || 3457;
  const authority = address.includes(':') ? `[${address}]` : address;
  const probe = async (headers) => {
    const response = await fetch(`http://${authority}:${port}/api/health`, {
      signal: AbortSignal.timeout(2_000), redirect: 'error', headers,
    });
    if (response.ok) return { status: response.status, health: await response.json() };
    await response.body?.cancel();
    return { status: response.status };
  };
  try {
    await waitForUpdateHealth(
      () => authenticatedUpdateHealth(probe, expectedToken),
      { version, buildId, pid: replacementPid, previousPid: serverPid, home: cockpitHome },
    );
    return null;
  } catch (error) {
    // Stop a replacement that never proved it was healthy and authenticated.
    await stopReplacement();
    return error.message;
  }
}

async function rollback(reason, fixCommand) {
  log(`Update failed: ${reason}`);
  writeState({ phase: 'rolling-back', error: reason });
  const restored = fromVersion !== 'unknown'
    && (await runNpm(['install', '-g', `${PKG}@${fromVersion}`, '--include=optional'])).ok;
  const recoveryError = !offline && restored ? await launchAndVerify(fromVersion) : null;
  const restarted = restored && !offline && !recoveryError;
  const rolledBack = restored && (offline
    ? readInstalledVersion() === fromVersion && (await missingAgentBinaries().catch(() => ['unknown'])).length === 0
    : restarted);
  writeState({
    phase: 'failed', error: recoveryError ? `${reason}. Recovery: ${recoveryError}` : reason,
    rolledBack, restarted, fixCommand, installed: readInstalledVersion(), finishedAt: Date.now(),
  });
  await finish(1);
}


main().catch(async (e) => {
  log(`updater crashed: ${e && e.stack ? e.stack : e}`);
  // Only recover an installed original release, using the normal boot and
  // authentication checks. A failed install may have left a partial package.
  let restarted = false;
  if (!offline && !pidAlive(serverPid)) {
    try {
      await stopReplacement();
      if (readInstalledVersion() === fromVersion) restarted = !(await launchAndVerify(fromVersion));
    } catch (error) {
      log(`Recovery failed: ${error.message}`);
    }
  }
  writeState({ phase: 'failed', error: String(e), restarted, finishedAt: Date.now() });
  await finish(1);
});
