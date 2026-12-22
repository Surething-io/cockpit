/**
 * cockpit doctor — what is missing for Cockpit to work here, and how to fix it.
 *
 *   cockpit doctor           one line per check; problems carry a `fix:` line
 *   cockpit doctor --json    { version, ok, problems, checks: [{ id, status, summary, fix? }] }
 *
 * Written for two readers: a person after an install that "does nothing", and an
 * agent that installed Cockpit for them and must tell which step only the person
 * can take. So it runs without a server (that is often the problem), never prints a
 * key or token (only whether one is saved), and every problem names its fix.
 *
 * status: ok · info (optional, not set up — fine unless you want it) · warn (something
 * will not work) · fail (Cockpit will not work). Exit 0 when nothing is warn/fail, 1
 * otherwise.
 *
 * Only plain-JS checks live here (the CLI has no TS loader in production): each one
 * reads the same source its runtime counterpart does — scripts/agentBinaries.mjs for
 * the bundled engine binaries, the credential files for the API-key engines,
 * bin/bridgeInstall.mjs for the browser bridge's native host.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COCKPIT_HOME_DIR, SERVER_LOG_PATH } from './cockpitHome.mjs';
import { cliVersion, printJsonDoc } from './cli/client.mjs';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REINSTALL = 'npm uninstall -g @surething/cockpit && npm install -g @surething/cockpit';

/** The API-key engines: label → credential file under the data dir (paths.ts *_CREDENTIALS_FILE). */
export const KEY_ENGINES = [
  ['DeepSeek', 'deepseek'],
  ['Kimi', 'kimi'],
  ['GLM', 'glm'],
  ['Ark (Volcengine)', 'ark'],
  ['Bailian (Alibaba Cloud)', 'bailian'],
];

/** `a.b.c` >= `x.y.z` for plain numeric versions. */
export function versionAtLeast(have, need) {
  const a = String(have).replace(/^v/, '').split('.').map(Number);
  const b = String(need).replace(/^[^\d]*/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

/**
 * Every check, in display order. `deps` is the outside world, injectable for tests.
 * @returns {Promise<Array<{ id: string, status: 'ok'|'info'|'warn'|'fail', summary: string, fix?: string }>>}
 */
export async function collectChecks(deps = {}) {
  const d = {
    nodeVersion: process.versions.node,
    platform: process.platform,
    home: COCKPIT_HOME_DIR,
    cli: cliVersion(),
    requiredNode: readRequiredNode(),
    findRunning: async () => (await import('./cock-service.mjs')).findRunning(),
    missingBinaries: async () => (await import('../scripts/agentBinaries.mjs')).missingAgentBinaries(),
    bridgeManifests: async () => bridgeManifests(),
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: existsSync,
    mode: (p) => statSync(p).mode,
    ...deps,
  };
  const checks = [];
  const add = (id, status, summary, fix) => checks.push({ id, status, summary, ...(fix ? { fix } : {}) });

  // Node.js
  if (d.requiredNode && !versionAtLeast(d.nodeVersion, d.requiredNode)) {
    add('node', 'fail', `Node.js ${d.nodeVersion} is too old (Cockpit needs ${d.requiredNode})`,
      'Install a newer Node.js (https://nodejs.org), then reinstall Cockpit');
  } else {
    add('node', 'ok', `Node.js ${d.nodeVersion}${d.requiredNode ? ` (needs ${d.requiredNode})` : ''}`);
  }

  // Data directory
  if (!d.exists(d.home)) {
    add('data-dir', 'info', `Data directory ${d.home} does not exist yet (created on first start)`);
  } else if (d.platform !== 'win32' && (d.mode(d.home) & 0o077) !== 0) {
    add('data-dir', 'warn', `Data directory ${d.home} is readable by other users`,
      `chmod 700 ${shellQuote(d.home)}  (or restart Cockpit, which tightens it)`);
  } else {
    add('data-dir', 'ok', `Data directory ${d.home}`);
  }

  // Server
  const running = await d.findRunning().catch(() => null);
  if (!running) {
    add('server', 'info', 'Cockpit server is not running', 'cockpit start');
  } else if (running.version && d.cli && running.version !== d.cli) {
    add('server', 'warn', `Server on port ${running.port} runs v${running.version}, this CLI is v${d.cli}`,
      'cockpit restart  (or cockpit update, so both run the same version)');
  } else {
    add('server', 'ok', `Server running on port ${running.port}${running.version ? ` (v${running.version})` : ''}`);
  }

  // Bundled engine binaries (Claude, Codex, Grok)
  const missing = await d.missingBinaries().catch(() => null);
  if (missing === null) {
    add('engine-binaries', 'warn', 'Could not check the bundled engine binaries', REINSTALL);
  } else if (missing.length) {
    add('engine-binaries', 'warn', `Native ${missing.join(', ')} binary missing: ${missing.length > 1 ? 'those engines' : 'that engine'} will not start`, REINSTALL);
  } else {
    add('engine-binaries', 'ok', 'Claude, Codex and Grok binaries installed (sign-in is checked by each engine)');
  }

  // API-key engines: only whether a key is saved — never the key.
  const withKey = [];
  const withoutKey = [];
  for (const [label, dir] of KEY_ENGINES) {
    (savedKey(d, join(d.home, dir, 'credentials.json')) ? withKey : withoutKey).push(label);
  }
  if (withKey.length) add('api-keys', 'ok', `API key saved for ${withKey.join(', ')}`);
  if (withoutKey.length) {
    add('api-keys-missing', 'info', `No API key for ${withoutKey.join(', ')} (only needed to use them)`,
      'Settings → the engine → paste its key');
  }

  // Browser bridge native host (`cockpit browser` drives Chrome through it).
  const manifests = await d.bridgeManifests().catch(() => null);
  if (manifests === null) {
    add('browser-bridge', 'info', 'Browser bridge: not checked on this platform');
  } else if (!manifests.length) {
    add('browser-bridge', 'info', 'Browser bridge native host is not registered (needed for `cockpit browser` on Chrome tabs)',
      'Start Cockpit once (it registers the host), then install the OpenCockpit Bridge extension');
  } else {
    add('browser-bridge', 'ok', `Browser bridge native host registered for ${manifests.join(', ')}`);
  }

  return checks;
}

function readRequiredNode() {
  try {
    return JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')).engines?.node ?? '';
  } catch {
    return '';
  }
}

/** Whether a credential file holds a non-empty `apiKey`. Never returns the value. */
function savedKey(d, file) {
  try {
    const key = JSON.parse(d.readFile(file))?.apiKey;
    return typeof key === 'string' && key.trim().length > 0;
  } catch {
    return false;
  }
}

/** Browsers with the native host manifest installed; null where manifests are not files (Windows). */
async function bridgeManifests() {
  if (process.platform === 'win32') return null;
  const { browserManifestDirs, HOST_NAME } = await import('./bridgeInstall.mjs');
  const all = browserManifestDirs(process.platform, homedir());
  if (!all.length) return null;
  // Every base sits in one parent (Application Support, ~/.config): name each by what follows it.
  const root = all.map(({ base }) => dirname(base)).reduce((a, b) => (a.length <= b.length ? a : b));
  return all
    .filter(({ dir }) => existsSync(join(dir, `${HOST_NAME}.json`)))
    .map(({ base }) => relative(root, base).replace(/[\\/]User Data$/, ''));
}

function shellQuote(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

const MARKS = { ok: '✓', info: '·', warn: '!', fail: '✗' };

/** Human report. */
export function formatChecks(checks, { cli = '', home = '' } = {}) {
  const lines = [`Cockpit doctor${cli ? ` (v${cli})` : ''}${home ? ` — data dir ${home}` : ''}`, ''];
  for (const c of checks) {
    lines.push(`${MARKS[c.status]} ${c.summary}`);
    if (c.fix && c.status !== 'ok') lines.push(`    fix: ${c.fix}`);
  }
  const problems = checks.filter((c) => c.status === 'warn' || c.status === 'fail').length;
  lines.push('', problems ? `${problems} problem${problems > 1 ? 's' : ''} found. Server log: ${SERVER_LOG_PATH}` : 'No problems found.');
  return lines.join('\n');
}

/** Run as `cockpit doctor`; returns the exit code. */
export async function runDoctor(argv = []) {
  const checks = await collectChecks();
  const problems = checks.filter((c) => c.status === 'warn' || c.status === 'fail');
  if (argv.includes('--json')) {
    printJsonDoc({ ok: problems.length === 0, problems: problems.length, checks });
  } else {
    process.stdout.write(`${formatChecks(checks, { cli: cliVersion(), home: COCKPIT_HOME_DIR })}\n`);
  }
  return problems.length ? 1 : 0;
}
