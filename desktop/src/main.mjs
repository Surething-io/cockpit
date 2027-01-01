// OpenCockpit desktop app — Electron main process.
//
// The app is a dedicated browser for the npm-installed cockpit, nothing more:
//
//   - It never bundles or owns a server. It finds the `cockpit` CLI on the
//     user's PATH (installing the npm package if asked) and drives it with
//     `cockpit start | stop | restart`. The server it starts is the same
//     detached background server a terminal user gets from `cockpit start`,
//     so closing the window or quitting the app leaves it running.
//   - It shows one or more computers (docs/xdr/pdr/PDR-0015): a rail on the left
//     (launcher/rail.html, the window's own page) and, beside it, one view per
//     computer holding that computer's own Cockpit. The computer the app runs on
//     is one of them, not required; only that one is started and stopped here.
//     Each remote computer has its own session, so cookies never mix — not even
//     between two tunnels that both end at `localhost`.
//   - It loads http://localhost:<port>/ exactly like a browser tab would, so
//     the origin gate (src/lib/auth.ts) and every feature work unchanged, and
//     Chrome tabs on the same server can stay open side by side.
//   - It updates itself through `cockpit app update`, never electron-updater:
//     builds are unsigned and Squirrel.Mac refuses to update unsigned apps.
//     The app version is pinned to the npm package version it ships with.
import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, screen, session, shell, webContents, WebContentsView } from 'electron';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { hostname } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { resolveUserEnv } from './userEnv.mjs';
import {
  MIN_NODE_VERSION,
  NPM_PACKAGE,
  cockpitHomeOf,
  compareVersions,
  findTools,
  portOf,
  probeHealth,
  runTool,
  shellUpdateFor,
} from './cockpitCli.mjs';
import { LOCAL_ID, initialsOf, newsCount, parseOpenLink, placeMachine, reachOf, reachOfSite, readHealth, runningCount, savedMachines, siteOfLink } from './machines.mjs';
import { createStrings } from './strings.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER_FILE = join(__dirname, 'launcher', 'launcher.html');
const LAUNCHER_URL = pathToFileURL(LAUNCHER_FILE).href;
const RAIL_FILE = join(__dirname, 'launcher', 'rail.html');
const RAIL_URL = pathToFileURL(RAIL_FILE).href;
/** The same page over the machine's: a strip at the edge, and the folded rail while it floats. */
const FLOAT_URL = `${RAIL_URL}?float`;
const DIALOG_FILE = join(__dirname, 'launcher', 'dialog.html');
const DIALOG_URL = pathToFileURL(DIALOG_FILE).href;
const PRELOAD_FILE = join(__dirname, 'launcher', 'preload.cjs');
const NODE_DOWNLOAD_URL = 'https://nodejs.org/en/download';
const RELEASES_URL = 'https://github.com/Surething-io/cockpit/releases/latest';
// The newest release's desktop-checksums.json, for a computer without cockpit.
const LATEST_SHELL_URL = 'https://cdn.jsdelivr.net/npm/@surething/cockpit@latest/desktop-checksums.json';
const LOG_LINES_KEPT = 200;

// The rail has the width of Cockpit's project sidebar (w-56 at 14px root).
/** Folded, the rail takes no room: this much of the page's edge brings it up. */
const RAIL_EDGE = 8;
const RAIL_WIDE = 196;
/** Beside the floating rail, for its shadow. */
const RAIL_SHADOW = 16;
// Below this a Cockpit page switches to the phone UI (public/boot.js).
const PAGE_MIN_WIDTH = 768;

// Granted to a Cockpit's own origin only. Everything else — including pages a
// browser bubble loads in an iframe — is denied.
const ALLOWED_PERMISSIONS = new Set([
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
  'media',
  'notifications',
]);

// Another web app gets less: nobody is asked, so it must not read the clipboard or listen.
const SITE_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'notifications']);

// A development run (`electron .`) gets its own profile, so it neither shares
// the single-instance lock with an installed app nor touches its preferences.
// Must precede the lock: the lock lives in the userData directory.
if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'OpenCockpit Dev'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => focusMainWindow());
}

// Cockpit's own language setting, as its pages report it; the system's until one has.
const LANGUAGES = new Set(['en', 'zh']);
/** @type {string | null} */
let language = null;
const t = createStrings(() => language ?? app.getLocale());

// ─────────────────────────────────────────────────────────
// State shared by every window
// ─────────────────────────────────────────────────────────

/** @type {{ env: Record<string,string>, source: string } | null} */
let userEnv = null;
/** @type {{ node: string|null, npm: string|null, cockpit: string|null }} */
let tools = { node: null, npm: null, cockpit: null };
// The server on this computer, while it answers.
let serverOrigin = null;
let busy = false;

/**
 * The computers, in the order of the rail. Null until the first start has found
 * out whether this one has cockpit.
 * @type {Array<{ id: string, name: string, local?: boolean, origin?: string, url?: string, theme?: string }> | null}
 */
let machines = null;
/** The machine the main window shows. */
let activeId = null;

/**
 * What is known about a machine right now; nothing of it is saved. `launcher` is
 * what its view shows while its Cockpit cannot be: see launcher.js for the phases.
 */
const live = new Map();
function liveOf(id) {
  if (!live.has(id)) {
    live.set(id, { launcher: { phase: id === LOCAL_ID ? 'idle' : 'connected', log: [] }, reach: 'online', misses: 0, news: 0, running: 0, access: 0, serverId: null, sentList: '' });
  }
  return live.get(id);
}

const machineOf = (id) => machines?.find((m) => m.id === id) ?? null;
const originOfMachine = (id) => (id === LOCAL_ID ? serverOrigin : (machineOf(id)?.origin ?? null));
/** Some other web app than Cockpit. It is shown, and never told anything about the machines. */
const isSite = (id) => machineOf(id)?.url !== undefined;
/** What its page opens with. */
function homeUrlOf(id) {
  const origin = originOfMachine(id);
  return machineOf(id)?.url ?? (origin && `${origin}/`);
}
const nameOf = (m) => m.name || t(m.local ? 'thisComputer' : 'unnamedComputer');

function setMachineState(id, next) {
  const info = liveOf(id);
  info.launcher = { ...info.launcher, ...next };
  for (const page of pagesOf(id)) {
    if (page.view.webContents.getURL() === LAUNCHER_URL) page.view.webContents.send('launcher:state', launcherStateOf(id));
  }
  updateRail();
}

function launcherStateOf(id) {
  const m = machineOf(id);
  return { ...liveOf(id).launcher, machine: m ? { name: nameOf(m), address: m.origin ? new URL(m.origin).host : null } : null, strings: t.all() };
}

/** The state of this computer's server. */
function setState(next) {
  setMachineState(LOCAL_ID, next);
}

function appendLog(line) {
  setState({ log: [...liveOf(LOCAL_ID).launcher.log, line].slice(-LOG_LINES_KEPT) });
}

/** Bundle the running app lives in: OpenCockpit.app on macOS, the install dir on Windows. */
function installedAppPath() {
  const exe = app.getPath('exe');
  return process.platform === 'darwin' ? resolve(exe, '..', '..', '..') : dirname(exe);
}

// ─────────────────────────────────────────────────────────
// Boot: find cockpit, start it if needed, connect
// ─────────────────────────────────────────────────────────

async function refreshEnvironment() {
  userEnv = await resolveUserEnv();
  tools = findTools(userEnv.env);
}

async function nodeIsUsable() {
  if (!tools.node || !tools.npm) return { ok: false, version: null };
  const { code, output } = await runTool(tools.node, ['-v'], { env: userEnv.env, timeoutMs: 10_000 });
  const version = code === 0 ? output.trim() : null;
  return { ok: version !== null && compareVersions(version, MIN_NODE_VERSION) >= 0, version };
}

/**
 * Walk from "nothing known" to a connected window. Safe to call again at any
 * point (retry, after an install, after the server stopped).
 */
async function boot() {
  if (busy) return;
  busy = true;
  try {
    serverOrigin = null;
    setState({ phase: 'checking', message: null, log: [] });
    await refreshEnvironment();

    if (!tools.cockpit) {
      const node = await nodeIsUsable();
      setState(
        node.ok
          ? { phase: 'need-install' }
          : { phase: 'need-node', nodeVersion: node.version, minNode: MIN_NODE_VERSION },
      );
      return;
    }

    let port = portOf(userEnv.env);
    let health = await probeHealth(port);
    if (!health) {
      setState({ phase: 'starting' });
      const res = await runTool(tools.cockpit, ['start'], { env: userEnv.env, onLine: appendLog });
      port = portOf(userEnv.env);
      health = await probeHealth(port);
      if (!health) {
        setState({ phase: 'failed', message: t('startFailed', { code: res.code }) });
        return;
      }
    }
    connect(port);
  } finally {
    busy = false;
  }
}

function connect(port) {
  serverOrigin = `http://localhost:${port}`;
  setState({ phase: 'connected' });
  reloadLauncherPages(LOCAL_ID);
  buildMenu();
  checkMachine(LOCAL_ID);
  checkForAppUpdate();
}

async function installCockpit() {
  if (busy || !tools.npm) return;
  busy = true;
  let ok = false;
  try {
    setState({ phase: 'installing', log: [] });
    appendLog(`$ npm install -g ${NPM_PACKAGE}`);
    const res = await runTool(tools.npm, ['install', '-g', NPM_PACKAGE], { env: userEnv.env, onLine: appendLog });
    ok = res.code === 0;
    if (!ok) {
      const denied = /EACCES|EPERM/.test(res.output);
      setState({ phase: 'install-failed', message: t(denied ? 'installDenied' : 'installFailed', { code: res.code }) });
    }
  } finally {
    busy = false;
  }
  if (ok) await boot();
}

// ─────────────────────────────────────────────────────────
// Server menu actions
// ─────────────────────────────────────────────────────────

async function serverCommand(command) {
  if (!tools.cockpit) return boot();
  if (command === 'stop') {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: [t('stopConfirm'), t('cancel')],
      defaultId: 1,
      cancelId: 1,
      message: t('stopTitle'),
      detail: t('stopDetail'),
    });
    if (response !== 0) return;
  }
  if (command === 'start') return boot();

  serverOrigin = null;
  for (const page of pagesOf(LOCAL_ID)) loadPage(page);
  setState({ phase: command === 'stop' ? 'stopping' : 'restarting', log: [] });
  const res = await runTool(tools.cockpit, [command], { env: userEnv.env, onLine: appendLog });
  if (command === 'stop') {
    setState(res.code === 0 ? { phase: 'stopped' } : { phase: 'failed', message: t('stopFailed', { code: res.code }) });
    return;
  }
  await boot();
}

// ─────────────────────────────────────────────────────────
// Desktop app self-update (via `cockpit app update`)
//
// The app is a thin shell that rarely changes, so "an update exists" means
// "the installed cockpit carries a different shell than this build" (see
// availableShellUpdate), not "cockpit is newer". Checking costs nothing (one
// local request, plus `cockpit app status` once per cockpit version), so it
// runs every few minutes; downloading ~100 MB is the user's call. By default
// an available update is only announced (notification + "Download Update" in
// the menu); "Download Updates Automatically" in the menu, off by default,
// lets it fetch in the background instead.
//
// Downloading stages the update beside the app (`--stage`: download, verify,
// unpack) while the user keeps working. Once staged, the menu offers "Restart
// to Update"; otherwise it is swapped in when the app quits (`--apply`), so
// the next launch is simply the new version.
// ─────────────────────────────────────────────────────────

const UPDATE_CHECK_INTERVAL_MS = 5 * 60_000;
// After a failed automatic download, wait this long before trying again on our
// own: a bad network or checksum must not mean 100 MB every 5 minutes.
const UPDATE_RETRY_AFTER_FAILURE_MS = 60 * 60_000;

/**
 * idle → available → downloading → ready; downloading → failed.
 * @type {{ status: 'idle'|'available'|'downloading'|'ready'|'failed', version: string|null, percent: number, error: string|null, failedAt: number }}
 */
let update = { status: 'idle', version: null, percent: 0, error: null, failedAt: 0 };
let applyingUpdate = false;
let announcedVersion = null;

function setUpdate(next) {
  update = { ...update, ...next };
  buildMenu();
}

// The app's own preferences (not cockpit's: the browser UI has no use for them).
const PREFS_FILE = () => join(app.getPath('userData'), 'preferences.json');
const DEFAULT_PREFS = { autoDownloadUpdates: false, railFolded: true };

function readPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(readFileSync(PREFS_FILE(), 'utf8')) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function writePrefs(next) {
  try {
    mkdirSync(dirname(PREFS_FILE()), { recursive: true });
    writeFileSync(PREFS_FILE(), JSON.stringify({ ...readPrefs(), ...next }, null, 2));
  } catch {
    // Unwritable profile: the choice still applies for this session.
  }
}

/** Where `cockpit app update --stage` leaves its work. Keep in sync with bin/cock-app.mjs#stagedDirFor. */
function stagedUpdateDir() {
  return join(dirname(installedAppPath()), '.opencockpit-update');
}

/** Version of a complete staged update other than the running app, or null. */
function readStagedVersion() {
  try {
    const { version } = JSON.parse(readFileSync(join(stagedUpdateDir(), 'staged.json'), 'utf8'));
    return version && version !== app.getVersion() ? version : null;
  } catch {
    return null;
  }
}

/** Fingerprint of this build's shell, stamped in by desktop/scripts/build.mjs. */
function ownShellHash() {
  try {
    return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).shellHash ?? null;
  } catch {
    return null;
  }
}

/** Run the cockpit CLI detached, so it outlives us (it waits for our exit). */
function spawnCockpitDetached(args) {
  const child =
    process.platform === 'win32'
      ? spawn([tools.cockpit, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), {
          env: userEnv.env,
          shell: true,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      : spawn(tools.cockpit, args, { env: userEnv.env, detached: true, stdio: 'ignore' });
  child.unref();
}

function lastLine(output) {
  return (
    String(output || '')
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .pop()
      ?.replace(/^✗\s*/, '') ?? ''
  );
}

// `cockpit app status` only needs asking again once cockpit itself changed,
// which the server's version (one local request) tells us for free.
let shellCheck = { serverVersion: null, version: null };

/**
 * Whether the installed cockpit carries a different desktop shell than this
 * build: returns the version to update to, or null. Most cockpit releases
 * leave the shell unchanged, and then there is nothing to download.
 */
async function availableShellUpdate({ fresh = false } = {}) {
  if (!tools.cockpit) return releasedShellUpdate({ fresh });
  const health = serverOrigin ? await probeHealth(Number(new URL(serverOrigin).port)) : null;
  if (!health) return { reachable: false, version: null };
  if (!fresh && shellCheck.serverVersion === health.version) return { reachable: true, version: shellCheck.version };
  const res = await runTool(tools.cockpit, ['app', 'status', '--json'], { env: userEnv.env, timeoutMs: 15_000 });
  let pkg = null;
  try {
    pkg = JSON.parse(lastLine(res.output));
  } catch {
    // An older cockpit without `app status`: it records no fingerprint either.
  }
  const version = res.code === 0 ? shellUpdateFor(ownShellHash(), pkg) : null;
  shellCheck = { serverVersion: health.version, version };
  return { reachable: true, version };
}

/**
 * The same question on a computer that only shows other machines: there is no
 * cockpit here to ask, nor to fetch the update, so the answer comes from the
 * newest release and the user downloads it by hand. Asked at most once a day.
 */
const RELEASE_CHECK_INTERVAL_MS = 24 * 60 * 60_000;
let releaseCheck = { at: 0, version: null };
async function releasedShellUpdate({ fresh }) {
  if (!fresh && Date.now() - releaseCheck.at < RELEASE_CHECK_INTERVAL_MS) return { reachable: true, version: releaseCheck.version };
  try {
    const res = await fetch(LATEST_SHELL_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { reachable: false, version: null };
    releaseCheck = { at: Date.now(), version: shellUpdateFor(ownShellHash(), await res.json()) };
    return { reachable: true, version: releaseCheck.version };
  } catch {
    return { reachable: false, version: null };
  }
}

/**
 * Periodic and on-connect check. Never downloads unless the user opted in;
 * otherwise it only announces, once per version.
 */
async function checkForAppUpdate() {
  if (!app.isPackaged || !userEnv) return;
  if (update.status === 'downloading' || update.status === 'ready') return;
  const { version } = await availableShellUpdate();
  if (!version) return;

  if (tools.cockpit && readPrefs().autoDownloadUpdates) {
    const recentlyFailed = update.status === 'failed' && Date.now() - update.failedAt < UPDATE_RETRY_AFTER_FAILURE_MS;
    if (!recentlyFailed) await downloadUpdate(version, { manual: false });
    return;
  }
  if (update.status !== 'available' || update.version !== version) setUpdate({ status: 'available', version });
  if (announcedVersion !== version) {
    announcedVersion = version;
    if (tools.cockpit) notify(t('updateAvailableTitle'), t('updateAvailableBody', { version }), () => promptDownload());
    else notify(t('updateAvailableTitle'), t('updateByHandBody', { version }), () => shell.openExternal(RELEASES_URL));
  }
}

/** "Check for Desktop App Update…" from the menu. */
async function checkForAppUpdateManually() {
  if (!app.isPackaged) {
    dialog.showMessageBox({ message: t('updateDevBuild') });
    return;
  }
  if (update.status === 'ready') return promptRestartToUpdate();
  if (update.status === 'downloading') return;
  const { reachable, version } = await availableShellUpdate({ fresh: true });
  if (!reachable) {
    dialog.showMessageBox({ message: t(tools.cockpit ? 'updateNeedsServer' : 'updateUnreachable') });
    return;
  }
  if (!version) {
    dialog.showMessageBox({ message: t('updateNone', { version: app.getVersion() }) });
    return;
  }
  setUpdate({ status: 'available', version });
  await promptDownload();
}

async function promptDownload() {
  if (update.status !== 'available' && update.status !== 'failed') return;
  if (!tools.cockpit) {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: [t('openDownloadPage'), t('later')],
      defaultId: 0,
      cancelId: 1,
      message: t('updateAvailableTitle'),
      detail: t('updateByHandDetail', { current: app.getVersion(), next: update.version }),
    });
    if (response === 0) shell.openExternal(RELEASES_URL);
    return;
  }
  const { response } = await dialog.showMessageBox({
    type: 'info',
    buttons: [t('download'), t('later')],
    defaultId: 0,
    cancelId: 1,
    message: t('updateAvailableTitle'),
    detail: t('updateAvailableDetail', { current: app.getVersion(), next: update.version }),
  });
  if (response === 0) await downloadUpdate(update.version, { manual: true });
}

/** Stage `version` in the background (`cockpit app update --stage`). */
async function downloadUpdate(version, { manual }) {
  if (update.status === 'downloading' || update.status === 'ready' || !tools.cockpit) return;
  setUpdate({ status: 'downloading', version, percent: 0, error: null });
  const res = await runTool(tools.cockpit, ['app', 'update', '--stage', '--target', installedAppPath()], {
    env: userEnv.env,
    onLine: (line) => {
      const m = /^\s*(\d{1,3})%\s*$/.exec(line);
      if (m && Number(m[1]) !== update.percent) setUpdate({ percent: Number(m[1]) });
    },
  });
  const staged = res.code === 0 ? readStagedVersion() : null;
  if (staged) {
    setUpdate({ status: 'ready', version: staged });
    if (manual) promptRestartToUpdate();
    else notify(t('updateReadyTitle'), t('updateReadyBody', { version: staged }), () => promptRestartToUpdate());
    return;
  }
  const error = lastLine(res.output) || t('updateFailedUnknown', { code: res.code });
  setUpdate({ status: 'failed', error, failedAt: Date.now() });
  if (manual) dialog.showMessageBox({ type: 'error', message: t('updateFailed'), detail: error });
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const note = new Notification({ title, body });
  note.on('click', onClick);
  note.show();
}

async function promptRestartToUpdate() {
  const { response } = await dialog.showMessageBox({
    type: 'info',
    buttons: [t('restartNow'), t('later')],
    defaultId: 0,
    cancelId: 1,
    message: t('updateReadyTitle'),
    detail: t('updateReadyDetail', { current: app.getVersion(), next: update.version }),
  });
  if (response === 0) restartToUpdate();
}

function restartToUpdate() {
  if (update.status !== 'ready' || applyingUpdate) return;
  applyingUpdate = true;
  spawnCockpitDetached(['app', 'update', '--apply', '--target', installedAppPath(), '--wait-pid', String(process.pid), '--relaunch']);
  app.quit();
}

/** On quit, a staged update is swapped in so the next launch is the new version. */
function applyUpdateOnQuit() {
  if (update.status !== 'ready' || applyingUpdate || !tools.cockpit) return;
  applyingUpdate = true;
  spawnCockpitDetached(['app', 'update', '--apply', '--target', installedAppPath(), '--wait-pid', String(process.pid)]);
}

function startUpdateChecks() {
  if (!app.isPackaged) return;
  // An update downloaded in an earlier session that never got applied.
  const staged = readStagedVersion();
  if (staged) setUpdate({ status: 'ready', version: staged });
  setInterval(() => checkForAppUpdate(), UPDATE_CHECK_INTERVAL_MS).unref?.();
}

/** Update entries for the menu: the action for the current state, plus the opt-in. */
function updateMenuItems() {
  const action = (() => {
    switch (update.status) {
      case 'available':
        return { label: t('menuUpdateAvailable', { version: update.version }), click: () => (tools.cockpit ? downloadUpdate(update.version, { manual: true }) : promptDownload()) };
      case 'downloading':
        return { label: t('menuUpdateDownloading', { percent: update.percent }), enabled: false };
      case 'ready':
        return { label: t('menuUpdateReady', { version: update.version }), click: () => restartToUpdate() };
      case 'failed':
        return { label: t('menuUpdateRetry'), click: () => downloadUpdate(update.version, { manual: true }) };
      default:
        return { label: t('menuCheckUpdate'), click: () => checkForAppUpdateManually() };
    }
  })();
  return [
    action,
    {
      label: t('menuAutoDownload'),
      type: 'checkbox',
      checked: readPrefs().autoDownloadUpdates,
      click: (item) => {
        writePrefs({ autoDownloadUpdates: item.checked });
        if (item.checked) checkForAppUpdate();
      },
    },
  ];
}

// ─────────────────────────────────────────────────────────
// Windows and navigation policy
// ─────────────────────────────────────────────────────────

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The machine a web contents shows: a page's view, or a window that page opened. */
const machineIdOfContents = new WeakMap();

function originOfContents(contents) {
  const id = machineIdOfContents.get(contents);
  return id ? originOfMachine(id) : null;
}

function openExternalSafe(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}

function webPreferences(ses) {
  return {
    ...(ses ? { session: ses } : {}),
    preload: PRELOAD_FILE,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
  };
}

// The window keeps its native title bar; its light/dark look follows cockpit's
// own theme setting (System / Light / Dark) through nativeTheme.themeSource,
// which takes exactly those three values. The page reports the setting (see
// public/boot.js); the last one is remembered so the next launch — launcher
// page and window background included — starts in the right shade.
// With several machines it is the setting of the one in front.
const THEME_SOURCES = new Set(['system', 'light', 'dark']);

function applyThemeSource(source) {
  if (!THEME_SOURCES.has(source) || nativeTheme.themeSource === source) return;
  nativeTheme.themeSource = source;
  writePrefs({ themeSource: source });
}

/** The language of the machine in front, for the rail, menu and dialogs. Remembered like the theme. */
function applyLanguage(next) {
  if (!LANGUAGES.has(next) || next === language) return;
  language = next;
  writePrefs({ language });
  buildMenu();
  updateRail();
  updateTitles();
  for (const page of pages) {
    if (page.view.webContents.getURL() === LAUNCHER_URL) page.view.webContents.send('launcher:state', launcherStateOf(page.machineId));
  }
}

function windowBackground() {
  // launcher.css --bg, so the window never flashes the other shade.
  return nativeTheme.shouldUseDarkColors ? '#0b0d10' : '#f6f7f9';
}

/**
 * One Cockpit page: a view that shows a machine's Cockpit, or the launcher page
 * while that is not possible. It lives in the main window or in an extra one.
 *
 * `home` marks the page the rail switches to; a machine has at most one. The
 * others are extra windows (File → New Window).
 * @typedef {{ machineId: string, view: WebContentsView, win: BaseWindow | null, home: boolean, full: boolean }} Page
 */
/** @type {Set<Page>} */
const pages = new Set();
/** @type {BrowserWindow | null} */
let mainWindow = null;

const pagesOf = (id) => [...pages].filter((p) => p.machineId === id);
const homePageOf = (id) => pagesOf(id).find((p) => p.home) ?? null;
/** Cookies and storage of one machine. This computer keeps the app's default session. */
function sessionOf(id) {
  const ses = id === LOCAL_ID ? session.defaultSession : session.fromPartition(`persist:machine-${id}`);
  if (!sessionsWithPolicy.has(ses)) {
    sessionsWithPolicy.add(ses);
    installPermissionPolicy(ses, id);
  }
  return ses;
}
const sessionsWithPolicy = new WeakSet();

function createPage(id, { home }) {
  const view = new WebContentsView({ webPreferences: webPreferences(sessionOf(id)) });
  view.setBackgroundColor(windowBackground());
  const contents = view.webContents;
  /** @type {Page} */
  const page = { machineId: id, view, win: null, home, full: false };
  pages.add(page);
  machineIdOfContents.set(contents, id);

  // A server that went away: show the launcher instead of Chromium's error
  // page, so "Start" or "Try again" is one click away.
  contents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* ERR_ABORTED: superseded navigation */) return;
    if (isSite(id) || originOf(url) === originOfMachine(id)) showUnreachable(id, page);
  });
  // The same when something answers, but not Cockpit's page: a tunnel in front of
  // a stopped server, or the token gate after the token was replaced.
  contents.on('did-navigate', (_e, url, status) => {
    if (originOf(url) !== originOfMachine(id)) return;
    const reach = (isSite(id) ? reachOfSite : reachOf)(status);
    if (reach === 'signin') showSignIn(id, page);
    else if (reach === 'offline' && id !== LOCAL_ID) showUnreachable(id, page);
  });
  contents.on('page-title-updated', () => updateTitles());
  contents.on('enter-html-full-screen', () => { page.full = true; layoutWindow(page.win); });
  contents.on('leave-html-full-screen', () => { page.full = false; layoutWindow(page.win); });
  contents.on('destroyed', () => pages.delete(page));
  loadPage(page);
  return page;
}

/** Cockpit when the machine can be reached as far as we know, else the launcher. */
function loadPage(page) {
  const url = homeUrlOf(page.machineId);
  if (url && liveOf(page.machineId).launcher.phase === 'connected') page.view.webContents.loadURL(url).catch(() => {});
  else page.view.webContents.loadFile(LAUNCHER_FILE).catch(() => {});
}

function reloadLauncherPages(id) {
  for (const page of pagesOf(id)) {
    const url = page.view.webContents.getURL();
    if (url === LAUNCHER_URL || url === '') loadPage(page);
  }
}

function showUnreachable(id, page) {
  if (id === LOCAL_ID) serverOrigin = null;
  else Object.assign(liveOf(id), { reach: 'offline', news: 0, running: 0 });
  setMachineState(id, { phase: id === LOCAL_ID ? 'stopped' : 'offline', log: [] });
  page.view.webContents.loadFile(LAUNCHER_FILE).catch(() => {});
}

function showSignIn(id, page) {
  liveOf(id).reach = 'signin';
  setMachineState(id, { phase: 'signin', log: [] });
  page.view.webContents.loadFile(LAUNCHER_FILE).catch(() => {});
}

/** Show the machine's Cockpit again wherever the launcher stood in for it. */
function reconnect(id) {
  if (id === LOCAL_ID) return boot();
  liveOf(id).reach = 'online';
  setMachineState(id, { phase: 'connected' });
  reloadLauncherPages(id);
}

function closePage(page) {
  pages.delete(page);
  const { win, view } = page;
  page.win = null;
  if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
  if (!view.webContents.isDestroyed()) view.webContents.close();
}

function attachPage(page, win) {
  if (page.win === win) return;
  if (page.win && !page.win.isDestroyed()) page.win.contentView.removeChildView(page.view);
  page.win = win;
  win.contentView.addChildView(page.view);
  if (win === mainWindow && railView) win.contentView.addChildView(railView); // stays on top
  layoutWindow(win);
}

// ── Layout ──

const railFits = () => !mainWindow || mainWindow.getContentBounds().width >= RAIL_WIDE + PAGE_MIN_WIDTH;
const railFolded = () => readPrefs().railFolded || !railFits();

function layoutWindow(win) {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  for (const page of pages) {
    if (page.win !== win) continue;
    const x = win === mainWindow && !page.full ? (railFolded() ? 0 : RAIL_WIDE) : 0;
    page.view.setBounds({ x, y: 0, width: Math.max(width - x, 0), height });
    page.view.setVisible(win !== mainWindow || page.machineId === activeId);
  }
  if (win === mainWindow && railView) {
    const full = [...pages].some((p) => p.win === win && p.full && p.machineId === activeId);
    railView.setVisible(railFolded() && !full && !!machines?.length);
    railView.setBounds({ x: 0, y: 0, width: railFloats ? RAIL_WIDE + RAIL_SHADOW : RAIL_EDGE, height });
  }
}

// ── The folded rail ──
// Gone until the pointer comes to the left edge, then over the page, and gone again
// once the pointer has left. A view of its own, as nothing the window's page draws can
// lie on top of a machine's view.

/** @type {WebContentsView | null} */
let railView = null;
let railFloats = false;
/** A row is being dragged: the pointer may stray. */
let railHeld = false;
let railWatch = null;
const RAIL_LEAVE_MS = 300;
const RAIL_WATCH_MS = 100;
/** The slide in rail.css. */
const RAIL_SLIDE_MS = 160;

function createRailView(win) {
  railView = new WebContentsView({ webPreferences: webPreferences() });
  railView.setBackgroundColor('#00000000');
  railView.webContents.on('did-finish-load', () => updateRail({ force: true }));
  railView.webContents.loadURL(FLOAT_URL).catch(() => {});
  win.contentView.addChildView(railView);
}

function floatRail() {
  if (railFloats || !mainWindow || !railFolded()) return;
  railFloats = true;
  layoutWindow(mainWindow);
  updateRail();
  // By the pointer itself: a view is not told when it leaves fast, or into another view.
  let outSince = 0;
  railWatch = setInterval(() => {
    if (!mainWindow) return dropRail();
    const { x, y } = screen.getCursorScreenPoint();
    const box = mainWindow.getContentBounds();
    const inside = x >= box.x && x < box.x + RAIL_WIDE && y >= box.y && y < box.y + box.height;
    if (inside || railHeld) outSince = 0;
    else if (!outSince) outSince = Date.now();
    else if (Date.now() - outSince >= RAIL_LEAVE_MS) dropRail();
  }, RAIL_WATCH_MS);
}

function dropRail() {
  clearInterval(railWatch);
  if (!railFloats) return;
  railFloats = false;
  railHeld = false;
  updateRail();
  // Narrow again once it has slid out.
  setTimeout(() => layoutWindow(mainWindow), RAIL_SLIDE_MS);
}

function foldRail(folded) {
  writePrefs({ railFolded: folded });
  dropRail();
  layoutWindow(mainWindow);
  updateRail();
  buildMenu(); // its check mark
}

// ── The main window ──

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: PAGE_MIN_WIDTH,
    minHeight: 480,
    title: 'OpenCockpit',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: webPreferences(),
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', (event) => event.preventDefault()); // see updateTitles
  win.on('resize', () => {
    layoutWindow(win);
    updateRail(); // folds by itself when narrow
  });
  // Views outlive a window they are only children of.
  win.on('close', () => {
    for (const page of [...pages]) if (page.win === win) closePage(page);
    railView?.webContents.close();
  });
  win.on('closed', () => {
    mainWindow = null;
    dropRail();
    railView = null;
    currentChanged();
  });
  win.loadFile(RAIL_FILE);
  createRailView(win);
  if (machines && activeId) selectMachine(activeId);
  return win;
}

function focusWindow(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function focusMainWindow() {
  focusWindow(mainWindow ?? createMainWindow());
}

// ── Extra windows ──

function createPageWindow(page) {
  const win = new BaseWindow({
    width: 1280,
    height: 860,
    minWidth: PAGE_MIN_WIDTH,
    minHeight: 480,
    title: 'OpenCockpit',
    backgroundColor: windowBackground(),
  });
  win.on('resize', () => layoutWindow(win));
  win.on('focus', () => {
    page.view.webContents.focus();
    currentChanged();
  });
  win.on('close', () => {
    if (page.win === win) closePage(page);
  });
  win.on('closed', () => currentChanged());
  attachPage(page, win);
  updateTitles();
  page.view.webContents.focus();
  return win;
}

function openExtraWindow(id) {
  if (id) createPageWindow(createPage(id, { home: false }));
}

// ── What is in front ──

/** The window the user works in: the focused one, else the main one. */
const frontWindow = () => BaseWindow.getFocusedWindow() ?? mainWindow;

function currentContents() {
  const win = frontWindow();
  if (!win) return null;
  const page = [...pages].find((p) => p.win === win && (win !== mainWindow || p.machineId === activeId));
  return page?.view.webContents ?? (win instanceof BrowserWindow ? win.webContents : null);
}

function currentMachineId() {
  const contents = currentContents();
  return (contents && machineIdOfContents.get(contents)) ?? null;
}

let lastCurrent;
function currentChanged() {
  const id = currentMachineId();
  if (id === lastCurrent) return;
  lastCurrent = id;
  const m = id ? machineOf(id) : null;
  if (m?.theme) applyThemeSource(m.theme);
  if (m?.language) applyLanguage(m.language);
  buildMenu();
}

function reloadCurrent(ignoreCache) {
  const contents = currentContents();
  if (!contents) return;
  if (ignoreCache) contents.reloadIgnoringCache();
  else contents.reload();
}

/** By `step`, or back to the actual size with 0. */
function zoomCurrent(step) {
  const contents = currentContents();
  if (contents) contents.zoomLevel = step === 0 ? 0 : contents.zoomLevel + step;
}

function openInBrowser() {
  const url = homeUrlOf(currentMachineId());
  if (url) shell.openExternal(url);
}

/** The page's own title (the project), and which machine once there is a choice. */
function updateTitles() {
  const titleOf = (page) => {
    const m = machineOf(page.machineId);
    const own = page.view.webContents.getURL() === LAUNCHER_URL ? '' : page.view.webContents.getTitle();
    const machine = m && (machines.length > 1 || !m.local) ? nameOf(m) : '';
    return [own, machine].filter(Boolean).join(' — ') || 'OpenCockpit';
  };
  if (mainWindow) {
    const page = [...pages].find((p) => p.win === mainWindow && p.machineId === activeId);
    mainWindow.setTitle(page ? titleOf(page) : 'OpenCockpit');
  }
  for (const page of pages) if (page.win && page.win !== mainWindow && !page.win.isDestroyed()) page.win.setTitle(titleOf(page));
}

// Applies to every webContents, including windows a page opens itself.
app.on('web-contents-created', (_e, contents) => {
  // Top-level navigation stays on that machine's cockpit. A previewed HTML page,
  // a link without target=_blank, or a stray redirect would otherwise replace the
  // whole app with a foreign page that still has our window.
  contents.on('will-navigate', (event, url) => {
    const origin = originOfContents(contents);
    if (origin !== null && originOf(url) === origin) return;
    // Another web app signs in on pages of other addresses and comes back.
    if (isSite(machineIdOfContents.get(contents)) && /^https?:/i.test(url)) return;
    event.preventDefault();
    openExternalSafe(url);
  });
  contents.setWindowOpenHandler(({ url, disposition }) => {
    const origin = originOfContents(contents);
    // A window with a size, unlike a link to a new tab, is how such an app signs in.
    const signsIn = disposition === 'new-window' && /^https?:/i.test(url) && isSite(machineIdOfContents.get(contents));
    if (origin !== null && (originOf(url) === origin || signsIn)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 860, webPreferences: webPreferences(contents.session) } };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (win) => machineIdOfContents.set(win.webContents, machineIdOfContents.get(contents)));
});

function installPermissionPolicy(ses, id) {
  const allowed = (permission, url) => {
    const origin = originOfMachine(id);
    return (isSite(id) ? SITE_PERMISSIONS : ALLOWED_PERMISSIONS).has(permission) && origin !== null && originOf(url) === origin;
  };
  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  );
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    allowed(permission, requestingOrigin),
  );
}

// ─────────────────────────────────────────────────────────
// The computers: list, switching, reachability
// ─────────────────────────────────────────────────────────

const MACHINE_CHECK_INTERVAL_MS = 20_000;
const MACHINE_TIMEOUT_MS = 8_000;
/** The other computer tries up to five addresses, one after another. */
const GRANT_TIMEOUT_MS = 40_000;

/** First start: this computer is in the list when it has cockpit, as it always was. */
async function startMachines(lastMachine) {
  if (machines === null) {
    await refreshEnvironment();
    machines = tools.cockpit ? [{ id: LOCAL_ID, name: '', local: true }] : [];
    saveMachines();
  } else {
    // Not needed to show the others, but for updates and to offer this computer.
    refreshEnvironment().then(() => updateRail());
  }
  const first = machineOf(lastMachine) ?? machines[0];
  if (first) selectMachine(first.id);
  else updateRail();
  buildMenu();
  for (const m of machines) if (!m.local) checkMachine(m.id);
  setInterval(() => {
    for (const m of machines) {
      const { reach, misses } = liveOf(m.id);
      // Another web app has no news, so it is asked only while it is away.
      if (!m.url || reach !== 'online' || misses > 0) checkMachine(m.id);
    }
  }, MACHINE_CHECK_INTERVAL_MS).unref?.();
}

function saveMachines() {
  writePrefs({ machines });
}

function selectMachine(id) {
  if (!machineOf(id)) return;
  activeId = id;
  writePrefs({ lastMachine: id });
  if (mainWindow) {
    // Opened on first use, then kept: coming back does not load it again.
    attachPage(homePageOf(id) ?? createPage(id, { home: true }), mainWindow);
    layoutWindow(mainWindow);
    homePageOf(id).view.webContents.focus();
  }
  // Started once per run; after a Stop it waits for its button.
  if (id === LOCAL_ID && liveOf(LOCAL_ID).launcher.phase === 'idle') boot();
  updateRail();
  updateTitles();
  currentChanged();
}

/** The main window shows a machine as long as there is one. */
function selectAny() {
  if (machines.length > 0) selectMachine(machines[0].id);
  else {
    activeId = null;
    updateRail();
    updateTitles();
    currentChanged();
  }
}

/** Add the computer the app runs on, installing cockpit when it has none: the user asked for it. */
async function addLocalMachine() {
  if (machineOf(LOCAL_ID)) return;
  machines = [{ id: LOCAL_ID, name: '', local: true }, ...machines];
  live.delete(LOCAL_ID);
  saveMachines();
  liveOf(LOCAL_ID).launcher.phase = 'checking'; // so that selecting it does not boot a second time
  selectMachine(LOCAL_ID);
  await boot();
  if (liveOf(LOCAL_ID).launcher.phase === 'need-install') await installCockpit();
}

async function removeMachine(id) {
  const m = machineOf(id);
  if (!m) return;
  const options = {
    type: 'warning',
    buttons: [t('remove'), t('cancel')],
    defaultId: 1,
    cancelId: 1,
    message: t('removeTitle', { name: nameOf(m) }),
    detail: t(m.local ? 'removeLocalDetail' : 'removeDetail'),
  };
  const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
  if (response !== 0 || !machineOf(id)) return;

  machines = machines.filter((x) => x.id !== id);
  saveMachines();
  for (const page of pagesOf(id)) {
    const { win } = page;
    closePage(page);
    if (win && win !== mainWindow && !win.isDestroyed()) win.close();
  }
  for (const contents of webContents.getAllWebContents()) {
    if (machineIdOfContents.get(contents) === id) contents.close(); // windows its page opened
  }
  live.delete(id);
  if (!m.local) sessionOf(id).clearStorageData().catch(() => {});
  if (activeId === id) selectAny();
  else updateRail();
  updateTitles();
}

/**
 * Sign in to a machine with its open link, in that machine's own session: the
 * token gate answers with a cookie and the token itself is not kept. Returns the
 * `health` body, `site` when another web app answers, or `{ error }` as a string key.
 */
async function signIn(ses, { origin, token }, link) {
  const url = `${origin}/api/health${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  try {
    const res = await ses.fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS) });
    const answer = readHealth(res.status, await res.text());
    if (answer) return answer;
    const site = siteOfLink(link);
    return reachOfSite(await statusOfSite(ses, site.url)) === 'online' ? { site } : { error: 'linkUnreachable' };
  } catch {
    return { error: 'linkUnreachable' };
  }
}

/** The status another web app answers with. Its page is not read. Throws when nothing answers. */
async function statusOfSite(ses, url) {
  const res = await ses.fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS) });
  res.body?.cancel().catch(() => {});
  return res.status;
}

/** Add a machine by its open link, or any web app by its address, or give `existing` a new one. Resolves to `{ error }` or `{}`. */
async function connectMachine({ link, name, existing }) {
  const parsed = parseOpenLink(link);
  if (!parsed) return { error: 'linkInvalid', field: true };
  const { url } = siteOfLink(link);
  const taken = machines.find((m) => m.id !== existing && (m.url ? m.url === url : originOfMachine(m.id) === parsed.origin));
  if (taken) return { error: 'linkTaken', field: true };

  const id = existing ?? randomUUID();
  const ses = sessionOf(id);
  const { error, health, site } = await signIn(ses, parsed, link);
  // The same computer under another address: its Tailscale name and its IP, say.
  const same = health?.serverId && machines.find((m) => m.id !== existing && liveOf(m.id).serverId === health.serverId);
  if (error || same) {
    if (!existing) ses.clearStorageData().catch(() => {});
    return same ? { error: 'linkTaken', field: true } : { error };
  }
  if (existing) {
    if (!machineOf(existing)) return {};
    machines = machines.map((m) => (m.id === existing ? { ...m, origin: parsed.origin, url: site?.url } : m));
  } else {
    machines = [...machines, { id, name: name || (site ?? parsed).name, origin: parsed.origin, ...(site ? { url: site.url } : {}) }];
  }
  liveOf(id).serverId = health?.serverId ?? null;
  saveMachines();
  reconnect(id);
  selectMachine(id);
  checkMachine(id);
  return {};
}

/** Is it there, and does it have something for the user? One small request. */
async function checkMachine(id) {
  const origin = originOfMachine(id);
  if (!origin) return;
  const info = liveOf(id);
  let status = 0;
  let items = null;
  const url = machineOf(id)?.url;
  try {
    if (url) status = await statusOfSite(sessionOf(id), url);
    const res = url ? null : await sessionOf(id).fetch(`${origin}/api/overview`, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS) });
    if (res) status = res.status;
    if (res?.ok) items = (await res.json().catch(() => null))?.items; // an older Cockpit has no overview
    if (info.serverId === null && res?.ok) {
      const health = await sessionOf(id).fetch(`${origin}/api/health`, { credentials: 'include', signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS) });
      info.serverId = (await health.json().catch(() => null))?.serverId ?? null;
      countAccess(id);
    }
  } catch {
    // status 0 unless the answer broke off half way
  }
  // Removed, or given another address, while this was under way.
  if (live.get(id) !== info || originOfMachine(id) !== origin || machineOf(id)?.url !== url) return;
  const reach = (url ? reachOfSite : reachOf)(status);
  info.misses = reach === 'offline' ? info.misses + 1 : 0;
  // One missed answer is not news: what was known stays until the second.
  if (reach !== 'offline' || info.misses > 1) Object.assign(info, { news: newsCount(items), running: runningCount(items) });
  // This computer's server is watched by its page and the Server menu.
  if (id !== LOCAL_ID && (reach !== 'offline' || info.misses > 1)) {
    const back = info.reach !== 'online' && reach === 'online';
    info.reach = reach;
    if (back) return reconnect(id);
  }
  updateRail();
  if (reach === 'online') shareMachines(id);
}

// ─────────────────────────────────────────────────────────
// Sessions that work on another machine (docs/xdr/pdr/PDR-0016)
//
// Only this app is signed in to all of them. It tells each Cockpit the names of the
// others, and when a session asks to use one, it has that one issue a credential for
// the session and hands it over. The user allows it on the card in the chat. That stops
// an agent until they have; it does not hold off a script in that page, which could
// press the button too.
// ─────────────────────────────────────────────────────────

/** A request to a machine as the user, signed in. Null when it cannot be reached. */
async function askMachine(id, method, path, body, timeoutMs = MACHINE_TIMEOUT_MS) {
  const origin = originOfMachine(id);
  // Names of machines and credentials go through here: only ever to a Cockpit.
  if (!origin || isSite(id)) return null;
  try {
    const res = await sessionOf(id).fetch(`${origin}${path}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

/** What others call this machine; "This computer" would mean nothing to them. */
const nameElsewhere = (m) => m.name || (m.local ? hostname().replace(/\.local$/, '') : nameOf(m));

/** Tell a machine which others there are, when that changed. An older Cockpit does not listen. */
async function shareMachines(id) {
  if (isSite(id)) return;
  const info = liveOf(id);
  const list = machines.filter((m) => m.id !== id && liveOf(m.id).serverId).map((m) => ({
    id: liveOf(m.id).serverId,
    name: nameElsewhere(m),
    address: m.local ? hostname() : new URL(m.origin).host,
    online: m.local ? serverOrigin !== null : liveOf(m.id).reach === 'online',
  }));
  const text = JSON.stringify(list);
  if (info.sentList === text) return;
  info.sentList = text;
  if (!await askMachine(id, 'PUT', '/api/machines', { machines: list })) info.sentList = '';
}

const showMessage = (win, options) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));

/** The user let a session of machine `fromId` use the one with `serverId`. Resolves to what its card should say. */
async function allowMachine(fromId, requestId, serverId) {
  const from = machineOf(fromId);
  const target = machines.find((m) => m.id !== fromId && liveOf(m.id).serverId === serverId);
  if (!from || from.url || !target || target.url) return 'unknown';
  const issued = await askMachine(target.id, 'POST', '/api/session-access', { label: nameElsewhere(from) });
  if (!issued || issued.status >= 502) return 'offline';
  if (issued.status === 404) return 'outdated';
  if (issued.status !== 200 || issued.body?.serverId !== serverId) return 'failed';
  const { id, credential, addresses } = issued.body;
  // `localhost` here is this computer or a tunnel of it, not something the other can use.
  const here = target.local || /^(localhost|127\.[\d.]+|\[::1\])$/.test(new URL(target.origin).hostname) ? [] : [target.origin];
  const accepted = await askMachine(fromId, 'POST', '/api/machines/grant',
    { requestId, machineId: serverId, token: credential, addresses: [...here, ...addresses] }, GRANT_TIMEOUT_MS);
  if (accepted?.status === 200 && accepted.body?.reachable) {
    countAccess(target.id);
    return 'allowed';
  }
  // Not in use, so not left open.
  await askMachine(target.id, 'DELETE', '/api/session-access', { id });
  return accepted?.status === 200 ? 'unreachable' : 'failed';
}

/** How many sessions elsewhere can use a machine: only then does its row offer to end that. */
async function countAccess(id) {
  const listed = await askMachine(id, 'GET', '/api/session-access');
  if (!listed) return;
  liveOf(id).access = listed.body?.sessions?.length ?? 0;
  updateRail();
}

/** Which sessions elsewhere can use a machine, and the way to end that. */
async function showSessionAccess(id) {
  const m = machineOf(id);
  if (!m) return;
  const listed = await askMachine(id, 'GET', '/api/session-access');
  const sessions = listed?.status === 200 ? (listed.body?.sessions ?? []) : null;
  if (!sessions?.length) {
    const why = sessions ? 'accessNone' : listed?.status === 404 ? 'accessOutdated' : 'accessUnread';
    await showMessage(mainWindow, { type: sessions ? 'info' : 'warning', message: t(why, { name: nameOf(m) }) });
    if (sessions) countAccess(id);
    return;
  }
  const when = (at) => new Date(at).toLocaleString();
  const { response } = await showMessage(mainWindow, {
    type: 'warning',
    buttons: [t('accessEnd'), t('cancel')],
    defaultId: 1,
    cancelId: 1,
    message: t('accessTitle', { name: nameOf(m), count: sessions.length }),
    detail: [...sessions.slice(0, 10).map((s) => t('accessLine', { label: s.label, time: when(s.lastUsedAt) })), '', t('accessDetail')].join('\n'),
  });
  if (response !== 0) return;
  const ended = await askMachine(id, 'DELETE', '/api/session-access', {});
  if (ended?.status !== 200) await showMessage(mainWindow, { type: 'warning', message: t('accessKept', { name: nameOf(m) }) });
  countAccess(id);
}

// ─────────────────────────────────────────────────────────
// Rail, launcher and dialogs — only our own local pages may call these
// ─────────────────────────────────────────────────────────

function railState() {
  return {
    ready: machines !== null,
    installed: tools.cockpit !== null,
    folded: railFolded(),
    floats: railFloats,
    canUnfold: railFits(),
    strings: t.all(),
    machines: (machines ?? []).map((m) => {
      const info = liveOf(m.id);
      const selected = m.id === activeId;
      return {
        id: m.id,
        name: nameOf(m),
        initials: m.local ? null : initialsOf(m.name),
        address: m.origin ? new URL(m.origin).host : t('thisComputer'),
        selected,
        reach: m.local ? (info.launcher.phase === 'stopped' ? 'offline' : 'online') : info.reach,
        // Of the one in front the page itself says it.
        news: selected ? 0 : info.news,
        running: selected ? 0 : info.running,
        access: info.access,
      };
    }),
  };
}

let sentRail = '';
function updateRail({ force = false } = {}) {
  if (!mainWindow || mainWindow.webContents.isLoading()) return;
  const state = railState();
  const text = JSON.stringify(state);
  if (text === sentRail && !force) return;
  sentRail = text;
  mainWindow.webContents.send('rail:state', state);
  if (railView && !railView.webContents.isDestroyed()) railView.webContents.send('rail:state', state);
}

/** The buttons a row shows under the pointer. */
const RAIL_ACTIONS = {
  rename: (id) => openMachineDialog('rename', id),
  access: (id) => showSessionAccess(id),
  remove: (id) => removeMachine(id),
};

/** @type {{ win: BrowserWindow, kind: 'add'|'link'|'rename', id: string|null, dirty: boolean, pending: boolean } | null} */
let machineDialog = null;

/** A window of its own, because the views cover whatever the main window's page draws. */
function openMachineDialog(kind, id = null) {
  if (machineDialog) {
    machineDialog.win.focus();
    return;
  }
  if (!mainWindow) createMainWindow();
  const win = new BrowserWindow({
    parent: mainWindow,
    modal: true,
    width: 460,
    height: 200,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: t(kind === 'add' ? 'addComputer' : kind === 'link' ? 'newLinkTitle' : 'renameTitle'),
    backgroundColor: windowBackground(),
    webPreferences: webPreferences(),
  });
  win.setMenuBarVisibility(false);
  const state = { win, kind, id, dirty: false, pending: false };
  machineDialog = state;
  let leaving = false;
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('close', (event) => {
    if (leaving || (!state.dirty && !state.pending)) return;
    event.preventDefault();
    if (state.pending) return;
    dialog.showMessageBox(win, {
      type: 'question',
      buttons: [t('discard'), t('keepEditing')],
      defaultId: 1,
      cancelId: 1,
      message: t('discardTitle'),
      detail: t('discardDetail'),
    }).then(({ response }) => {
      if (response !== 0 || win.isDestroyed()) return;
      leaving = true;
      win.close();
    });
  });
  win.on('closed', () => { machineDialog = null; });
  win.loadFile(DIALOG_FILE);
}

function closeMachineDialog() {
  if (!machineDialog) return;
  machineDialog.dirty = false;
  machineDialog.pending = false;
  machineDialog.win.close();
}

async function submitMachineDialog({ link, name }) {
  const state = machineDialog;
  if (!state || state.pending) return {};
  const trimmed = String(name ?? '').trim().slice(0, 60);
  if (state.kind === 'rename') {
    if (!trimmed) return { error: 'nameEmpty', field: true };
    machines = machines.map((m) => (m.id === state.id ? { ...m, name: trimmed } : m));
    saveMachines();
    updateRail();
    updateTitles();
  } else {
    state.pending = true;
    const result = await connectMachine({ link, name: trimmed, existing: state.id });
    state.pending = false;
    if (result.error) return result;
  }
  if (machineDialog === state) closeMachineDialog();
  return {};
}

const fromPage = (event, url) => event.senderFrame?.url === url;
const pageOfSender = (event) => [...pages].find((p) => p.view.webContents === event.sender) ?? null;

function installIpc() {
  // Cockpit's theme and language, reported by the page whenever they change. Only the
  // top frame of a Cockpit's own origin may send it, and only a word of the list:
  // nothing else crosses this channel.
  const onSetting = (channel, key, allowed, apply) => ipcMain.on(channel, (event, value) => {
    const frame = event.senderFrame;
    const id = machineIdOfContents.get(event.sender);
    const origin = id ? originOfMachine(id) : null;
    if (!frame || frame.parent !== null || origin === null || originOf(frame.url) !== origin || isSite(id) || !allowed.has(value)) return;
    if (machineOf(id) && machineOf(id)[key] !== value) {
      machines = machines.map((m) => (m.id === id ? { ...m, [key]: value } : m));
      saveMachines();
    }
    if (id === currentMachineId()) apply(value);
  });
  onSetting('desktop:theme', 'theme', THEME_SOURCES, applyThemeSource);
  onSetting('desktop:language', 'language', LANGUAGES, applyLanguage);

  // Same sender check. One at a time.
  let allowing = false;
  ipcMain.handle('desktop:allow-machine', async (event, requestId, serverId) => {
    const frame = event.senderFrame;
    const id = machineIdOfContents.get(event.sender);
    const origin = id ? originOfMachine(id) : null;
    if (!frame || frame.parent !== null || origin === null || originOf(frame.url) !== origin || isSite(id)) return 'failed';
    if (allowing || typeof requestId !== 'string' || typeof serverId !== 'string') return 'failed';
    allowing = true;
    try {
      return await allowMachine(id, requestId, serverId);
    } finally {
      allowing = false;
    }
  });

  const onLauncher = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    const page = fromPage(event, LAUNCHER_URL) ? pageOfSender(event) : null;
    return page ? fn(page.machineId, ...args) : null;
  });
  onLauncher('launcher:get-state', (id) => launcherStateOf(id));
  onLauncher('launcher:strings', () => t.all());
  onLauncher('launcher:action', async (id, action) => {
    if (id !== LOCAL_ID) {
      if (action === 'retry') return reconnect(id);
      if (action === 'new-link') return openMachineDialog('link', id);
      return undefined;
    }
    switch (action) {
      case 'retry':
      case 'start':
        return boot();
      case 'install':
        return installCockpit();
      case 'open-node-site':
        return shell.openExternal(NODE_DOWNLOAD_URL);
      case 'open-logs':
        return shell.openPath(join(cockpitHomeOf(userEnv?.env ?? process.env), 'logs'));
      default:
        return undefined;
    }
  });

  const onRail = (channel, fn) => ipcMain.on(channel, (event, ...args) => {
    if ((fromPage(event, RAIL_URL) || fromPage(event, FLOAT_URL)) && machines) fn(...args);
  });
  ipcMain.on('rail:ready', (event) => { if (fromPage(event, RAIL_URL) || fromPage(event, FLOAT_URL)) updateRail({ force: true }); });
  onRail('rail:select', (id) => selectMachine(id));
  onRail('rail:action', (id, action) => { if (machineOf(id) && Object.hasOwn(RAIL_ACTIONS, action)) RAIL_ACTIONS[action](id); });
  onRail('rail:add', () => openMachineDialog('add'));
  onRail('rail:add-local', () => addLocalMachine());
  onRail('rail:place', (id, target, after) => {
    machines = placeMachine(machines, id, target, after === true);
    saveMachines();
    updateRail();
  });
  onRail('rail:fold', (folded) => foldRail(folded === true));
  onRail('rail:edge', () => floatRail());
  onRail('rail:hold', (held) => { railHeld = held === true; });

  const onDialog = (channel, fn) => ipcMain.handle(channel, (event, ...args) =>
    (fromPage(event, DIALOG_URL) && machineDialog?.win.webContents === event.sender ? fn(...args) : null));
  onDialog('dialog:context', () => {
    const m = machineDialog.id ? machineOf(machineDialog.id) : null;
    return {
      kind: machineDialog.kind,
      name: m ? nameOf(m) : '',
      local: machineDialog.kind === 'add' && !machineOf(LOCAL_ID) ? { installed: tools.cockpit !== null } : null,
      strings: t.all(),
    };
  });
  onDialog('dialog:submit', (values) => submitMachineDialog(values ?? {}));
  onDialog('dialog:dirty', (dirty) => { machineDialog.dirty = dirty === true; });
  onDialog('dialog:cancel', () => { machineDialog.win.close(); });
  onDialog('dialog:add-local', () => {
    closeMachineDialog();
    addLocalMachine();
  });
  // The page knows how tall its text is; shown once it fits.
  onDialog('dialog:height', (height) => {
    const { win } = machineDialog;
    if (Number.isFinite(height)) win.setContentSize(460, Math.min(Math.max(Math.ceil(height), 120), 640));
    if (!win.isVisible()) win.show();
  });
}

// ─────────────────────────────────────────────────────────
// Menu
// ─────────────────────────────────────────────────────────

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const updateItems = updateMenuItems();
  const current = currentMachineId();
  // Start and stop are for this computer only: greyed out while another one is in front.
  const local = current === LOCAL_ID;
  // The system's own items, named here: Electron always calls them in English.
  const item = (role, key) => ({ role, label: t(key) });
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac
      ? [
          {
            role: 'appMenu',
            submenu: [
              item('about', 'menuAbout'),
              ...updateItems,
              { type: 'separator' },
              item('services', 'menuServices'),
              { type: 'separator' },
              item('hide', 'menuHide'),
              item('hideOthers', 'menuHideOthers'),
              item('unhide', 'menuShowAll'),
              { type: 'separator' },
              item('quit', 'menuQuit'),
            ],
          },
        ]
      : []),
    {
      label: t('menuFile'),
      submenu: [
        { label: t('menuNewWindow'), accelerator: 'CmdOrCtrl+N', enabled: current !== null, click: () => openExtraWindow(currentMachineId()) },
        { label: t('menuAddComputer'), enabled: machines !== null, click: () => openMachineDialog('add') },
        { type: 'separator' },
        item('close', 'menuCloseWindow'),
        ...(isMac ? [] : [{ type: 'separator' }, item('quit', 'menuQuit')]),
      ],
    },
    {
      label: t('menuEdit'),
      submenu: [
        item('undo', 'menuUndo'),
        item('redo', 'menuRedo'),
        { type: 'separator' },
        item('cut', 'menuCut'),
        item('copy', 'menuCopy'),
        item('paste', 'menuPaste'),
        ...(isMac ? [item('pasteAndMatchStyle', 'menuPastePlain')] : []),
        item('delete', 'menuDelete'),
        item('selectAll', 'menuSelectAll'),
      ],
    },
    {
      label: t('menuView'),
      submenu: [
        { label: t('computers'), type: 'checkbox', checked: !readPrefs().railFolded, enabled: !!machines?.length, click: (menuItem) => foldRail(!menuItem.checked) },
        { type: 'separator' },
        // Not the menu roles: those act on the window's own page, which is the rail.
        { label: t('menuReload'), accelerator: 'CmdOrCtrl+R', click: () => reloadCurrent(false) },
        { label: t('menuForceReload'), accelerator: 'CmdOrCtrl+Shift+R', click: () => reloadCurrent(true) },
        { label: t('menuDevTools'), accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => currentContents()?.toggleDevTools() },
        { type: 'separator' },
        { label: t('menuActualSize'), accelerator: 'CmdOrCtrl+0', click: () => zoomCurrent(0) },
        { label: t('menuZoomIn'), accelerator: 'CmdOrCtrl+Plus', click: () => zoomCurrent(0.5) },
        // The same key without Shift.
        { label: t('menuZoomIn'), accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => zoomCurrent(0.5) },
        { label: t('menuZoomOut'), accelerator: 'CmdOrCtrl+-', click: () => zoomCurrent(-0.5) },
        { type: 'separator' },
        item('togglefullscreen', 'menuFullScreen'),
      ],
    },
    {
      label: t('menuServer'),
      submenu: [
        { label: t('menuStart'), enabled: local, click: () => serverCommand('start') },
        { label: t('menuRestart'), enabled: local, click: () => serverCommand('restart') },
        { label: t('menuStop'), enabled: local, click: () => serverCommand('stop') },
        { type: 'separator' },
        { label: t('menuOpenInBrowser'), enabled: current !== null, click: () => openInBrowser() },
        {
          label: t('menuOpenLogs'),
          enabled: local,
          click: () => shell.openPath(join(cockpitHomeOf(userEnv?.env ?? process.env), 'logs')),
        },
      ],
    },
    ...(isMac ? [{
      role: 'window', // macOS lists the open windows in it
      label: t('menuWindow'),
      submenu: [
        item('minimize', 'menuMinimize'),
        item('zoom', 'menuZoomWindow'),
        { type: 'separator' },
        item('front', 'menuBringToFront'),
      ],
    }] : [{ label: t('menuHelp'), submenu: updateItems }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ─────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────

// Lets the web UI tell it is running in the desktop app, should it ever need
// to; feature detection, never a version check.
app.userAgentFallback = `${app.userAgentFallback} CockpitDesktop/${app.getVersion()}`;

app.whenReady().then(() => {
  const prefs = readPrefs();
  if (THEME_SOURCES.has(prefs.themeSource)) nativeTheme.themeSource = prefs.themeSource;
  if (LANGUAGES.has(prefs.language)) language = prefs.language;
  machines = savedMachines(prefs.machines);
  installIpc();
  buildMenu();
  createMainWindow();
  startMachines(prefs.lastMachine);
  startUpdateChecks();

  app.on('activate', () => {
    if (!mainWindow) createMainWindow();
  });
  // Which machine the menu is about follows the window in front.
  app.on('browser-window-focus', () => currentChanged());
});

// The server is not ours to stop: like closing a browser, quitting only closes
// windows. macOS keeps the app in the Dock as usual.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => applyUpdateOnQuit());
