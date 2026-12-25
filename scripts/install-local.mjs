// npm run install:local [-- --no-restart] [-- --desktop]
//
// Build this checkout and put it where the global `cockpit` lives, plus the
// desktop app when its shell changed:
//
//   1. build (web, server, type check, desktop app) side by side, while the
//      installed server keeps running; any failure stops here
//   2. npm pack → unpack beside the installed package. Unchanged dependencies
//      keep their node_modules; changed ones are installed there by npm
//   3. restart: the server hands over to bin/updater.mjs, which swaps the
//      package in and puts the old one back if the new one does not start.
//      With no server running, the swap happens right here instead
//
//   --no-restart   stop after step 2; the next `cockpit restart` swaps it in
//   --desktop      build and install the desktop app even if it is unchanged
import { spawn } from 'child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { isDeepStrictEqual } from 'util';
import { defaultTarget, installApp, registerWithLaunchServices } from '../bin/cock-app.mjs';
import { findRunning } from '../bin/cock-service.mjs';
import {
  acquireLocalUpdate, applyStagedPackage, checkUpdateBinaries, discardStagedPackage, installBlocker,
  localUpdatePeers, markStagedPackage, runPostinstall, stagedPackagePaths,
} from '../bin/update-control.mjs';
import { shellHash } from '../desktop/scripts/shellHash.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const HAS_DESKTOP = process.platform === 'darwin' || isWindows;

class InstallError extends Error {}

const readPackage = (root) => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const seconds = (since) => `${((performance.now() - since) / 1000).toFixed(1)}s`;

/** Run a command to the end. Its output is returned, and shown only when it fails. */
function run(cmd, args, { env, live = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: live ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      // npm is npm.cmd on Windows, which needs a shell; quote what may hold spaces.
      shell: isWindows && cmd === 'npm',
    });
    let stdout = '';
    let all = '';
    child.stdout?.setEncoding('utf8').on('data', (text) => { stdout += text; all += text; });
    child.stderr?.setEncoding('utf8').on('data', (text) => { all += text; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise(stdout);
      else reject(new InstallError(`${all.trim()}\n\n${cmd} ${args.join(' ')} failed (exit ${code ?? 'signal'})`));
    });
  });
}

const shellArg = (path) => (isWindows ? `"${path}"` : path);

async function step(name, work) {
  const started = performance.now();
  try {
    const result = await work();
    console.log(`  ✓ ${name} (${seconds(started)})`);
    return result;
  } catch (error) {
    console.log(`  ✗ ${name} (${seconds(started)})`);
    throw error;
  }
}

/** Wait for all: a build still writing after we exit would trip the next run. */
async function together(steps) {
  const results = await Promise.allSettled(steps);
  const failed = results.filter((result) => result.status === 'rejected');
  if (failed.length) throw new InstallError(failed.map(({ reason }) => reason.message).join('\n\n'));
}

/** The shell fingerprint the installed desktop app was built from, or null. */
export function installedShellHash(app, platform = process.platform) {
  const archive = platform === 'darwin'
    ? join(app, 'Contents', 'Resources', 'app.asar') : join(app, 'resources', 'app.asar');
  try {
    // An asar keeps its files uncompressed, so package.json is readable in place.
    return /"shellHash":\s*"([^"]+)"/.exec(readFileSync(archive, 'latin1'))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** A clean fingerprint names exact sources; `-dirty` and `unknown` do not. */
export function desktopIsCurrent(installed, current) {
  return /^[0-9a-f]+$/.test(current) && installed === current;
}

/** Whether the installed node_modules serves the new package as it is. */
export function sameDependencies(installed, next) {
  return ['dependencies', 'optionalDependencies', 'overrides']
    .every((field) => isDeepStrictEqual(installed[field] ?? {}, next[field] ?? {}));
}

async function buildDesktop() {
  await run('npm', ['install', '--prefix', 'desktop', '--no-audit', '--no-fund']);
  // The unpacked app is all we install; compressing the release zip and dmg
  // takes nine tenths of a full desktop build.
  await run(process.execPath, [join('desktop', 'scripts', 'build.mjs'), isWindows ? '--win' : '--mac', 'dir']);
}

function builtDesktopApp() {
  const dist = join(ROOT, 'desktop', 'dist');
  if (isWindows) return join(dist, process.arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked');
  return join(dist, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'OpenCockpit.app');
}

async function installDesktop() {
  const app = builtDesktopApp();
  await installApp({ from: app, log: () => {} });
  // The build output has the same bundle id. Once macOS has seen it (opened
  // once, or browsed in Finder), LaunchServices may prefer that copy and the
  // installed one goes missing from the Applications list. Forget it.
  if (process.platform === 'darwin') await registerWithLaunchServices(app, { unregister: true });
}

/** Unpack the tarball beside the installed package, node_modules included if they changed. */
async function stagePackage(installRoot, tgz, reuseModules) {
  const staged = stagedPackagePaths(installRoot);
  if (reuseModules) {
    // -m: npm tarballs carry one fixed date, and the server builds ETags from it.
    // Windows ships bsdtar too; its full path avoids a GNU tar on PATH.
    const tar = isWindows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    await run(tar, ['-xmf', tgz, '-C', staged.directory]);
    for (const file of Object.values(readPackage(staged.package).bin)) chmodSync(join(staged.package, file), 0o755);
  } else {
    const prefix = join(staged.directory, 'prefix');
    await run('npm', ['install', '-g', '--prefix', shellArg(prefix), '--include=optional', '--no-audit', '--no-fund', shellArg(tgz)],
      { env: { COCKPIT_STAGED_INSTALL: '1' } });
    renameSync(join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', '@surething', 'cockpit'), staged.package);
  }
  markStagedPackage(installRoot, { reuseModules });
}

/** Refuse before minutes of building rather than after. */
async function checkInstallable(installRoot, swappable) {
  const peers = localUpdatePeers(installRoot);
  const running = await findRunning();
  if (peers.some((pid) => pid !== running?.pid)) {
    throw new InstallError(`Another Cockpit server (pid ${peers.join(', ')}) runs from ${installRoot} with a different COCKPIT_HOME. Stop it first.`);
  }
  if (!peers.length) return { serverPid: 0 };
  // The running server's own updater does the swap, so that one has to know how.
  const control = await import(pathToFileURL(join(installRoot, 'bin', 'update-control.mjs')).href);
  if (!swappable || !control.applyStagedPackage) {
    throw new InstallError('The installed Cockpit cannot switch to a local build while it runs. Run `cockpit stop`, then this again, then `cockpit start`.');
  }
  return { serverPid: peers[0] };
}

async function main() {
  const flags = process.argv.slice(2);
  const unknown = flags.find((flag) => !['--no-restart', '--desktop'].includes(flag));
  if (unknown) throw new InstallError(`Unknown option ${unknown}. Usage: npm run install:local [-- --no-restart] [-- --desktop]`);

  const started = performance.now();
  const next = readPackage(ROOT);
  const installRoot = join((await run('npm', ['root', '-g'])).trim(), '@surething', 'cockpit');
  // A first install, an `npm link`, or changed commands: npm has links to make.
  const swappable = existsSync(join(installRoot, '.next-prod', 'BUILD_ID')) && !lstatSync(installRoot).isSymbolicLink()
    && isDeepStrictEqual(readPackage(installRoot).bin, next.bin);
  const { serverPid } = await checkInstallable(installRoot, swappable);
  const blocker = swappable && installBlocker(installRoot);
  if (blocker) throw new InstallError(blocker);

  const desktop = HAS_DESKTOP && (flags.includes('--desktop')
    || !desktopIsCurrent(installedShellHash(defaultTarget(process.platform)), shellHash(ROOT)));

  console.log(`Building Cockpit ${next.version}${serverPid ? ' (the running server is not affected yet)' : ''}`);
  await together([
    step('web', () => run('npm', ['run', 'build'], { env: { COCKPIT_TYPES_CHECKED_SEPARATELY: '1' } })),
    step('types', () => run(process.execPath, [join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join('scripts', 'tsconfig.install.json')])),
    step('server', () => run('npm', ['run', 'build:server'])),
    ...(desktop ? [step('desktop app', buildDesktop)] : []),
  ]);
  if (HAS_DESKTOP && !desktop) console.log('  - desktop app unchanged, skipped');

  console.log('Installing');
  // Held only while files change: a server cannot start under this lock.
  const lock = acquireLocalUpdate(installRoot, serverPid);
  if (!lock.ok) throw new InstallError(lock.reason);
  process.once('exit', lock.release);
  const staged = stagedPackagePaths(installRoot);
  let complete = false;
  let deleteFiles = () => {};
  try {
    deleteFiles = discardStagedPackage(installRoot);
    mkdirSync(staged.directory, { recursive: true });
    const output = await step('pack', () => run('npm', ['pack', '--silent', '--pack-destination', shellArg(staged.directory)]));
    // Last line, in case a lifecycle script printed something first.
    const tgz = join(staged.directory, output.trim().split(/\r?\n/).pop());
    if (!swappable) {
      await step('npm install -g', () => run('npm', ['install', '-g', '--include=optional', shellArg(tgz)]));
    } else {
      const reuseModules = sameDependencies(readPackage(installRoot), next)
        && await checkUpdateBinaries(installRoot).then((missing) => !missing.length, () => false);
      await step(reuseModules ? 'unpack (dependencies unchanged)' : 'unpack and install changed dependencies',
        () => stagePackage(installRoot, tgz, reuseModules));
      rmSync(tgz, { force: true });
      if (!serverPid) await step('swap', async () => {
        await applyStagedPackage(installRoot);
        await runPostinstall(installRoot);
      });
    }
    complete = true;
  } finally {
    if (!complete || !serverPid) deleteFiles = discardStagedPackage(installRoot);
    lock.release();
    deleteFiles();
  }

  if (desktop) await step('desktop app', installDesktop);

  const reopen = desktop ? ' Reopen the desktop app to load its new version.' : '';
  if (!serverPid) {
    console.log(`\n✓ Installed in ${seconds(started)}. Run \`cockpit start\` to start the server.${reopen}`);
  } else if (flags.includes('--no-restart')) {
    console.log(`\n✓ Ready in ${seconds(started)}. Run \`cockpit restart\` to switch to it.${reopen}`);
  } else {
    await run(process.execPath, [join(installRoot, 'bin', 'cockpit.mjs'), 'restart'], { live: true });
    console.log(`\n✓ Installed and restarted in ${seconds(started)}. Refresh open pages.${reopen}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\n${error instanceof InstallError ? error.message : error.stack}\n\n✗ Not installed.`);
    process.exit(1);
  });
}
