// Runs under its own user-level systemd unit. Keep this entry point outside
// the release tree so it can switch versions without replacing itself.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, chmod, copyFile, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import {
  canonicalPath, checkUpdateBinaries, createUpdateRecord, managedControlSocket,
  MANAGED_PACKAGE_PATH as PACKAGE_PATH, resolveCockpitHome, UPDATE_PROTOCOL, UPDATE_WAIT_MS, updateJob, updatePaths,
  authenticatedUpdateHealth, waitForUpdateHealth,
} from './update-control.mjs';

const PACKAGE = '@surething/cockpit';
const REGISTRY = 'https://registry.npmjs.org';
const NPM_ARCHIVE_IDLE_MS = 90_000;
const DOWNLOAD_STATUS_INTERVAL_MS = 1_000;
const NPM_INSTALL_TIMEOUT_MS = 420_000;
const RUNTIME_KEYS = [
  'dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta',
  'bundledDependencies', 'bundleDependencies',
];
const exec = promisify(execFile);

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

class DownloadStalledError extends Error {}

function parseVersion(version) {
  if (typeof version !== 'string' || version !== version.trim() || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Expected a stable release version');
  }
  return version.split('.').map(BigInt);
}

function isNewer(version, installed) {
  const current = parseVersion(installed);
  const next = parseVersion(version);
  const firstDifferent = next.findIndex((part, index) => part !== current[index]);
  return firstDifferent !== -1 && next[firstDifferent] > current[firstDifferent];
}

function matchesSecret(value, token) {
  const supplied = Buffer.from(value);
  return supplied.length === token.length && timingSafeEqual(supplied, token);
}

function tokenCookie(header = '') {
  let token = '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1 || part.slice(0, separator).trim() !== 'cockpit_token') continue;
    try {
      token = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      token = '';
    }
  }
  return token;
}

async function archiveMatches(path, expected) {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return timingSafeEqual(hash.digest(), expected);
}

async function unpackArchive(archive, destination, run) {
  // GNU tar's escaped listing is one line per member. Reject escaped paths
  // and allow only regular files and directories inside the package root.
  const options = { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 };
  const { stdout } = await run('/usr/bin/tar', [
    '--list', '--verbose', '--numeric-owner', '--full-time', '--quoting-style=escape',
    '--gzip', '--file', archive,
  ], options);
  const entries = stdout.trimEnd().split('\n');
  for (const entry of entries) {
    const path = /^[-d]\S{9}\s+\d+\/\d+\s+\d+\s+\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)? (package\/.*)$/.exec(entry)?.[1];
    if (!path || path.includes('\\') || path.split('/').some((part) => part === '..')) {
      throw new Error('Unexpected npm archive entry');
    }
  }
  await run('/usr/bin/tar', [
    '--extract', '--gzip', '--file', archive, '--directory', dirname(destination),
    '--no-same-owner', '--no-same-permissions',
  ], options);
  await rename(join(dirname(destination), 'package'), destination);
}

// No --prefer-offline: it reuses cached packuments without revalidating, and
// npm does not refetch on ETARGET. A release pinning a dependency version
// published after the previous update then fails with "No matching version
// found" (1.1.19: claude-agent-sdk 0.3.353). Tarballs are content-addressed,
// so they still come from the cache.
export function npmInstallArgs(prefix, archive) {
  return [
    'install', '-g', '--prefix', prefix, '--include=optional',
    '--no-audit', '--no-fund', archive,
  ];
}

async function installWithNpm(npm, release, prefix, archive, logFile, node) {
  const installHome = join(release, 'install-home');
  await mkdir(installHome, { mode: 0o700 });
  const output = await open(logFile, 'a', 0o600);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(npm, npmInstallArgs(prefix, archive), {
        cwd: release,
        timeout: NPM_INSTALL_TIMEOUT_MS,
        stdio: ['ignore', output.fd, output.fd],
        env: {
          HOME: installHome,
          LANG: process.env.LANG || 'C.UTF-8',
          PATH: dirname(node) + ':/usr/bin:/bin',
          NPM_CONFIG_REGISTRY: REGISTRY,
          NPM_CONFIG_CACHE: join(homedir(), '.npm'),
          // npm rejects loading one path as two distinct config sources.
          NPM_CONFIG_USERCONFIG: join(release, 'user.npmrc'),
          NPM_CONFIG_GLOBALCONFIG: join(release, 'global.npmrc'),
        },
      });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`npm install ended with ${signal || `exit code ${code}`}`));
      });
    });
  } finally {
    await output.close();
    await rm(installHome, { recursive: true, force: true });
  }
}

export async function createManagedUpdater(env = process.env, { fetch: fetchImpl = fetch, run = exec } = {}) {
  const root = resolve(env.COCKPIT_INSTALL_BASE || join(homedir(), '.local/share/opencockpit-server'));
  const data = canonicalPath(resolveCockpitHome(env.COCKPIT_HOME ?? ''));
  const releases = join(root, 'releases');
  const port = Number(env.COCKPIT_UPDATE_PORT ?? 3459);
  const appPort = Number(env.COCKPIT_APP_PORT ?? 3457);
  const origin = URL.parse(env.COCKPIT_UPDATE_ORIGIN || '');
  const token = Buffer.from(env.COCKPIT_TOKEN || '');
  const unit = env.COCKPIT_UPDATE_APP_UNIT || 'opencockpit.service';
  const node = env.COCKPIT_NODE || process.execPath;
  const npm = join(dirname(node), 'npm');
  if (!origin || origin.protocol !== 'https:' || env.COCKPIT_UPDATE_ORIGIN !== origin.origin || token.length < 32) {
    throw new Error('A private Cockpit token and HTTPS origin are required');
  }
  const allowedHosts = new Set([origin.host]);
  if (!origin.port) allowedHosts.add(origin.host + ':443');
  const paths = updatePaths(data);
  const { logPath: logFile } = paths;
  await mkdir(dirname(logFile), { recursive: true, mode: 0o700 });
  let updating = false;

  async function log(message) {
    await appendFile(logFile, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 }).catch(
      () => console.error('Could not write the managed updater log'),
    );
  }

  async function appHealth(headers) {
    // The authentication check must preserve the browser's Host while dialing
    // loopback. fetch sets the Host from the URL instead.
    const response = await new Promise((resolve, reject) => {
      get({
        host: '127.0.0.1', port: appPort, path: '/api/health', headers,
        signal: AbortSignal.timeout(3_000),
      }, resolve).once('error', reject);
    });
    const status = response.statusCode;
    if (status !== 200) {
      response.destroy();
      return { status, retryAfter: response.headers['retry-after'] };
    }
    let body = '';
    response.setEncoding('utf8');
    for await (const chunk of response) body += chunk;
    return { status, health: JSON.parse(body) };
  }

  const buildId = async (release) => (await readFile(join(release, PACKAGE_PATH, '.next-prod/BUILD_ID'), 'utf8')).trim();
  const systemctl = (action) => run('/usr/bin/systemctl', ['--user', action, '--', unit], { timeout: 35_000 });

  const awaitHealth = async (version, release) => waitForUpdateHealth(
    () => authenticatedUpdateHealth(appHealth, env.COCKPIT_TOKEN, {
      Host: origin.host, 'X-Forwarded-Proto': 'https',
    }),
    { version, buildId: await buildId(release), home: data },
  );

  async function releaseMetadata() {
    const response = await fetchImpl(REGISTRY + '/@surething%2fcockpit/latest', {
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`npm metadata request failed (HTTP ${response.status})`);
    }
    const release = await response.json();
    const version = release.version;
    parseVersion(version);
    const url = `${REGISTRY}/${PACKAGE}/-/cockpit-${version}.tgz`;
    if (release.name !== PACKAGE || release.dist?.tarball !== url) {
      throw new Error('npm returned an unexpected Cockpit package');
    }
    const integrity = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(release.dist.integrity)?.[1];
    if (!integrity) throw new Error('npm did not provide valid SHA-512 integrity for this release');
    return { version, url, expected: Buffer.from(integrity, 'base64') };
  }

  async function downloadArchive({ version, url, expected }, staging, record) {
    const cache = join(root, 'cache', `cockpit-${version}.tgz`);
    const cached = await archiveMatches(cache, expected).catch((error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (cached) return cache;
    const archive = join(staging, 'cockpit.tgz');
    const controller = new AbortController();
    const idle = setTimeout(() => controller.abort(
      new DownloadStalledError(`No npm archive data received for ${NPM_ARCHIVE_IDLE_MS / 1_000} seconds.`),
    ), NPM_ARCHIVE_IDLE_MS);
    let receivedBytes = 0;
    let lastBytes = 0;
    let lastReported = performance.now();
    let totalBytes = null;
    // Clients can keep waiting while bytes arrive, even past the first job deadline.
    const reportDownload = (bytesPerSecond) => record.write({
      phase: 'downloading',
      download: { receivedBytes, totalBytes, bytesPerSecond },
      deadlineAt: Date.now() + UPDATE_WAIT_MS,
    });
    try {
      reportDownload(null);
      const response = await fetchImpl(url, { redirect: 'error', signal: controller.signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`npm download failed (HTTP ${response.status})`);
      }
      const length = Number(response.headers.get('content-length'));
      const encoding = response.headers.get('content-encoding');
      // Fetch can decode the body, in which case the wire length is not its size.
      if ((!encoding || encoding === 'identity') && Number.isSafeInteger(length) && length > 0) totalBytes = length;
      lastReported = performance.now();
      reportDownload(null);
      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          if (chunk.length > 0) {
            idle.refresh();
            receivedBytes += chunk.length;
            const now = performance.now();
            if (now - lastReported >= DOWNLOAD_STATUS_INTERVAL_MS) {
              reportDownload(Math.round((receivedBytes - lastBytes) * 1_000 / (now - lastReported)));
              lastBytes = receivedBytes;
              lastReported = now;
            }
          }
          callback(null, chunk);
        },
      });
      await pipeline(response.body, meter, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), {
        signal: controller.signal,
      });
    } catch (error) {
      throw controller.signal.reason ?? error;
    } finally {
      clearTimeout(idle);
    }
    record.write({ phase: 'verifying', download: null, deadlineAt: Date.now() + UPDATE_WAIT_MS });
    if (!await archiveMatches(archive, expected)) throw new Error('The downloaded package failed npm integrity verification');
    return archive;
  }

  async function prepareRelease(previous, metadata, record) {
    const release = await mkdtemp(join(releases, `${metadata.version}-`));
    try {
      const wanted = join(release, PACKAGE_PATH);
      await mkdir(dirname(wanted), { recursive: true });
      const archive = await downloadArchive(metadata, release, record);
      record.write({ phase: 'installing' });
      await unpackArchive(archive, wanted, run);
      const installed = join(previous, PACKAGE_PATH);
      const before = await readJson(join(installed, 'package.json'));
      const after = await readJson(join(wanted, 'package.json'));
      if (after.name !== PACKAGE || after.version !== metadata.version) {
        throw new Error('Archive does not contain the requested Cockpit release');
      }
      const reusable = RUNTIME_KEYS.every((key) => isDeepStrictEqual(before[key], after[key]))
        && !(await checkUpdateBinaries(installed, node).catch(() => ['unknown'])).length;
      if (reusable) {
        await run('/usr/bin/cp', ['-a', '--reflink=auto', join(installed, 'node_modules'), join(wanted, 'node_modules')],
          { timeout: 110_000 });
      } else {
        const packaged = join(release, 'npm-install.tgz');
        const prefix = join(release, 'npm');
        await copyFile(archive, packaged);
        await installWithNpm(npm, release, prefix, packaged, logFile, node);
        await rm(wanted, { recursive: true, force: true });
        await rename(join(prefix, PACKAGE_PATH), wanted);
        await rm(prefix, { recursive: true, force: true });
        await rm(packaged);
      }
      const next = await readJson(join(wanted, 'node_modules/next/package.json'));
      const stamp = await readJson(join(wanted, '.next-prod/cockpit-build.json'));
      if (next.version !== stamp.next || !await buildId(release)) {
        throw new Error('The npm build and Next.js runtime do not match');
      }
      const missing = await checkUpdateBinaries(wanted, node);
      if (missing.length) throw new Error(`Candidate is missing native ${missing.join(', ')} binaries`);
      for (const name of ['server.mjs', 'dist/auth.mjs']) {
        await run(node, ['--check', join(wanted, name)], { timeout: 10_000 });
      }
      const manifest = await readJson(join(wanted, 'package.json'));
      await mkdir(join(release, 'bin'));
      for (const name of ['cockpit', 'cockpit-dev']) {
        if (manifest.bin?.[name] === `./bin/${name}.mjs`) {
          await symlink(join('..', PACKAGE_PATH, 'bin', `${name}.mjs`), join(release, 'bin', name));
        }
      }
      await realpath(join(release, 'bin', 'cockpit'));
      await writeFile(join(release, 'cockpit-release.json'), JSON.stringify({ package: PACKAGE, version: metadata.version }));
      await rm(join(release, 'cockpit.tgz'), { force: true });
      return release;
    } catch (error) {
      await rm(release, { recursive: true, force: true });
      throw error;
    }
  }

  async function switchTo(release) {
    const link = join(root, `.next-release-${randomUUID()}`);
    await symlink(release, link);
    try {
      await rename(link, join(root, 'current'));
    } finally {
      await rm(link, { force: true });
    }
  }

  async function pruneReleases(previous, candidate) {
    const keep = new Set([basename(previous), basename(candidate)]);
    for (const entry of await readdir(releases, { withFileTypes: true })) {
      if (!entry.isDirectory() || keep.has(entry.name)) continue;
      const path = join(releases, entry.name);
      try {
        const marker = await readJson(join(path, 'cockpit-release.json'));
        if (marker.package === PACKAGE) await rm(path, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') await log(`Could not prune an old Cockpit release: ${error.message}`);
      }
    }
  }

  async function activate(previous, candidate, version, record) {
    const { from } = record.state;
    record.write({ phase: 'restarting', installed: version });
    let switched = false;
    try {
      await systemctl('stop');
      await switchTo(candidate);
      switched = true;
      await systemctl('start');
      await awaitHealth(version, candidate);
    } catch (error) {
      await log(`Activation failed; restoring the previous release: ${error.message}`);
      record.write({ phase: 'rolling-back' });
      let rolledBack = false;
      try {
        if (switched) {
          await systemctl('stop');
          await switchTo(previous);
        }
        await systemctl('start');
        await awaitHealth(from, previous);
        rolledBack = true;
      } catch (error) {
        await log(`Could not recover the previous release: ${error.message}`);
      }
      record.write({
        phase: 'failed', installed: rolledBack ? from : null, rolledBack, finishedAt: Date.now(),
        error: rolledBack ? 'Could not start the update. The previous release is healthy.'
          : 'The update and automatic recovery failed. Check the Cockpit systemd unit over SSH.',
      });
      if (rolledBack) await rm(candidate, { recursive: true, force: true }).catch(
        (error) => log(`Could not remove failed candidate: ${error.message}`),
      );
      return;
    }
    record.write({ phase: 'done', finishedAt: Date.now() });
    await log(`Updated Cockpit to ${version}`);
    await pruneReleases(previous, candidate).catch((error) => log(`Could not prune releases: ${error.message}`));
  }

  function reply(response, status, value, retryAfter) {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    if (retryAfter && /^\d+$/.test(retryAfter)) headers['Retry-After'] = retryAfter;
    response.writeHead(status, headers);
    response.end(JSON.stringify(value));
  }

  async function handle(request, response) {
    if (request.method !== 'POST') return reply(response, 405, { error: 'Use POST to request an update.' });
    if (request.url !== '/api/update' || request.headers['transfer-encoding']
        || (request.headers['content-length'] ?? '0') !== '0') {
      return reply(response, 400, { error: 'Updates do not take parameters.' });
    }
    const { origin: requestOrigin, host, authorization, cookie } = request.headers;
    const source = request.headers['x-forwarded-for'];
    if (!isIP(source ?? '') || requestOrigin !== origin.origin || !allowedHosts.has(host)
        || request.headers['x-forwarded-proto'] !== 'https') {
      return reply(response, 403, { error: 'Sign in to Cockpit before updating.' });
    }

    const headers = { Host: host, 'X-Forwarded-For': source, 'X-Forwarded-Proto': 'https' };
    if (authorization) headers.Authorization = authorization;
    if (cookie) headers.Cookie = cookie;
    const result = await appHealth(headers).catch(() => null);
    if (!result) return reply(response, 503, { error: 'Cockpit is not ready to update.' });
    if (result.status === 401 || result.status === 429) {
      return reply(response, result.status, { error: 'Sign in to Cockpit before updating.' }, result.retryAfter);
    }
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (result.status !== 200 || !(matchesSecret(bearer, token) || matchesSecret(tokenCookie(cookie), token))) {
      return reply(response, 401, { error: 'Sign in to Cockpit before updating.' });
    }
    // The old proxy route stays usable while existing browser tabs are being
    // replaced. Those clients expect install failures in the POST response.
    await start(response, request.headers['x-cockpit-update-protocol'] !== String(UPDATE_PROTOCOL));
  }

  async function start(response, legacy = false) {
    if (updating) return reply(response, 409, { error: 'An update is already running.' });
    updating = true;
    let record;
    try {
      const previous = await realpath(join(root, 'current'));
      const { version: from } = await readJson(join(previous, PACKAGE_PATH, 'package.json'));
      const job = { ...updateJob(from), mode: 'managed' };
      record = createUpdateRecord(data, job,
        (error) => void log(`Could not record update status: ${error.message}`));
      const accepted = { ok: true, ...job, ...paths, statusPort: null };
      record.write({ phase: 'preparing', installed: from });
      if (!legacy) reply(response, 202, accepted);
      const metadata = await releaseMetadata();
      if (!isNewer(metadata.version, from)) {
        record.write({ phase: 'done', unchanged: true, finishedAt: Date.now() });
        if (legacy) reply(response, 409, { error: `Cockpit ${from} is already up to date.` });
        return;
      }
      await log(`Preparing official npm release ${metadata.version}`);
      const installStartedAt = Date.now();
      const candidate = await prepareRelease(previous, metadata, record);
      record.write({ installMs: Date.now() - installStartedAt });
      if (legacy && !response.destroyed) reply(response, 202, accepted);
      await activate(previous, candidate, metadata.version, record);
    } catch (error) {
      await log(`Update failed: ${error.message}`);
      const downloadStalled = error instanceof DownloadStalledError;
      const message = downloadStalled ? error.message : 'Could not install the official Cockpit package. Check the updater log.';
      record?.write({ phase: 'failed', finishedAt: Date.now(), download: null, error: message,
        ...(downloadStalled && { errorCode: 'download-stalled' }) });
      if (!response.headersSent) reply(response, 502, { error: message });
    } finally {
      updating = false;
    }
  }

  async function handleControl(request, response) {
    if (request.method !== 'POST' || request.url !== '/api/update') return reply(response, 404, {});
    let body = '';
    for await (const chunk of request.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 8192) return reply(response, 400, { error: 'Invalid update request.' });
    }
    const { home, origin: requestOrigin } = JSON.parse(body);
    if (requestOrigin !== undefined && requestOrigin !== origin.origin) {
      return reply(response, 403, { error: 'Sign in to Cockpit before updating.' });
    }
    if (home !== undefined && (typeof home !== 'string' || canonicalPath(home) !== data)) {
      return reply(response, 409, { error: 'Cockpit and its managed updater must use the same absolute COCKPIT_HOME.' });
    }
    await start(response);
  }

  const listener = (handler) => createServer({ headersTimeout: 12_000 }, (request, response) => {
    handler(request, response).catch(async (error) => {
      await log(`Could not complete the update request: ${error.message}`);
      if (!response.headersSent) reply(response, 500, { error: 'Cockpit could not complete the update request.' });
    });
  });
  return { server: listener(handle), control: listener(handleControl), socket: managedControlSocket(root), port };
}

if (import.meta.main) {
  if (process.getuid?.() === 0) throw new Error('Run the updater as the Cockpit user');
  process.umask(0o077);
  const { server, control, socket, port } = await createManagedUpdater();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  await mkdir(dirname(socket), { recursive: true, mode: 0o700 });
  await chmod(dirname(socket), 0o700);
  await rm(socket, { force: true });
  control.listen(socket);
}
