'use client';

/**
 * Self-update progress, held OUTSIDE React.
 *
 * The update outlives the component that started it: the trigger lives in the
 * sidebar's version popover, which unmounts the moment the popover closes or
 * the sidebar collapses. State kept in that component died with it, which is
 * why the old flow could only show a spinner on the button itself. Here the
 * store is module-level (same pattern as SessionCompleteToast) and
 * UpdateProgressCard merely subscribes.
 *
 * The update record is authoritative for a tagged job. The local updater
 * can mirror the record on its loopback status port while Cockpit is down.
 * A health probe is only needed for older servers without tagged jobs.
 *
 * Plain fetch rather than the Effect runtime, matching useLatestVersion: these
 * client-side probes sit outside EFFECT.md's enforced globs (src/app/api/**,
 * src/lib/effect/**). They also have to survive the server being absent, which
 * is not a failure mode the shared runtime models.
 */

export type UpdateStage =
  | 'preparing'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'repairing'
  | 'rolling-back'
  | 'restarting'
  | 'done'
  | 'unconfirmed'
  | 'failed';

interface DownloadProgress {
  readonly receivedBytes: number;
  readonly totalBytes: number | null;
  readonly bytesPerSecond: number | null;
}

export interface UpdateProgressState {
  readonly visible: boolean;
  readonly stage: UpdateStage;
  /** Client clock, drives the elapsed counter. */
  readonly startedAt: number;
  /** Previous run's install duration — the only honest "how long" estimate. */
  readonly baselineMs: number | null;
  readonly installedVersion: string | null;
  /** npm had nothing newer — say "already up to date", not "updated to". */
  readonly upToDate: boolean;
  readonly error: string | null;
  readonly errorCode: string | null;
  readonly rolledBack: boolean;
  /** Shell command that fixes this particular failure. */
  readonly fixCommand: string;
  readonly logPath: string | null;
  /** Whether the most recent poll reached this job's status record. */
  readonly live: boolean;
  readonly managed: boolean;
  readonly download: DownloadProgress | null;
}

/** What to fall back to when the updater did not name a more specific fix. */
const DEFAULT_FIX = 'cockpit update';

const IDLE: UpdateProgressState = {
  visible: false,
  stage: 'preparing',
  startedAt: 0,
  baselineMs: null,
  installedVersion: null,
  upToDate: false,
  error: null,
  errorCode: null,
  rolledBack: false,
  fixCommand: DEFAULT_FIX,
  logPath: null,
  live: false,
  managed: false,
  download: null,
};

const POLL_MS = 1000;
const RECONNECT_POLL_MS = 5000;
/** The updater installs, may roll back (a second full install), and respawns. */
const LEGACY_WAIT_MS = 5 * 60_000;
/** Give up on the status port after this many consecutive misses, not the first:
 *  the updater binds it a beat after we get the response. */
const MAX_STATUS_MISSES = 3;
/** A state file older than this describes an update nobody is waiting on. */
const STALE_MS = 10 * 60_000;
/** Marks the last failure the user has acknowledged, so it stops reappearing. */
const SEEN_KEY = 'cockpit:update-seen-at';
const MANAGED_WATCH_KEY = 'cockpit:managed-update-watch';

let state: UpdateProgressState = IDLE;
const listeners = new Set<() => void>();
/** Guards a double-click: the second update would race the first's shutdown. */
let running = false;

function set(patch: Partial<UpdateProgressState>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function subscribeUpdateProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getUpdateProgress(): UpdateProgressState {
  return state;
}

export function dismissUpdateProgress(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch { /* private mode — worst case the card reappears once */ }
  set({ visible: false });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Health {
  readonly pid: number | null;
  readonly version: string | null;
}

async function readHealth(): Promise<Health | null> {
  try {
    const res = await fetch('/api/health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { pid?: number; version?: string };
    return {
      pid: typeof body.pid === 'number' ? body.pid : null,
      version: body.version ?? null,
    };
  } catch {
    return null;
  }
}

interface UpdaterState {
  readonly updateId?: string;
  readonly deadlineAt?: number;
  readonly mode?: string;
  readonly phase?: string;
  readonly error?: string;
  readonly errorCode?: string;
  readonly download?: DownloadProgress | null;
  readonly installed?: string;
  readonly installMs?: number;
  readonly prevInstallMs?: number;
  readonly rolledBack?: boolean;
  readonly unchanged?: boolean;
  readonly fixCommand?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/** The on-disk record, via the main port. Only reachable when a server is up. */
async function readRecordedState(id?: string): Promise<{
  state: UpdaterState | null;
  logPath: string | null;
  serverTime?: number;
  reachable: boolean;
}> {
  try {
    const res = await fetch(id ? `/api/update-state?job=${encodeURIComponent(id)}` : '/api/update-state', {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return { state: null, logPath: null, reachable: false };
    const body = (await res.json()) as { state?: UpdaterState | null; logPath?: string; serverTime?: number };
    return { state: body.state ?? null, logPath: body.logPath ?? null, serverTime: body.serverTime, reachable: true };
  } catch {
    return { state: null, logPath: null, reachable: false };
  }
}

/** The live record, via the updater's loopback port. Only while the server is down. */
async function readLiveState(port: number): Promise<UpdaterState | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    return (await res.json()) as UpdaterState;
  } catch {
    return null;
  }
}

function stageFromPhase(phase: string | undefined): UpdateStage {
  switch (phase) {
    case 'downloading':
      return 'downloading';
    case 'verifying':
      return 'verifying';
    case 'installing':
      return 'installing';
    case 'repairing':
      return 'repairing';
    case 'rolling-back':
      return 'rolling-back';
    case 'restarting':
    case 'done':
      return 'restarting';
    default:
      return 'preparing';
  }
}

function progressFromRecord(live: UpdaterState): Partial<UpdateProgressState> {
  return {
    stage: stageFromPhase(live.phase),
    installedVersion: live.installed ?? state.installedVersion,
    baselineMs: state.baselineMs ?? live.prevInstallMs ?? null,
    managed: live.mode === 'managed' || state.managed,
    download: live.phase === 'downloading' ? live.download ?? null : null,
  };
}

function fail(error: string, extra: Partial<UpdateProgressState> = {}): void {
  set({ stage: 'failed', error, ...extra });
}

interface UpdateWatch {
  readonly updateId?: string;
  readonly deadlineAt: number;
  readonly startedAt: number;
  readonly statusPort: number | null;
  readonly legacyBefore?: Health | null;
}

interface ManagedWatch {
  readonly updateId: string;
  readonly startedAt: number;
  readonly deadlineAt: number;
}

function readManagedWatch(): ManagedWatch | null {
  try {
    const raw = window.sessionStorage.getItem(MANAGED_WATCH_KEY);
    if (!raw) return null;
    const job = JSON.parse(raw) as Partial<ManagedWatch> | null;
    return job && typeof job.updateId === 'string' && /^[\w-]{1,64}$/.test(job.updateId)
      && typeof job.startedAt === 'number' && Number.isFinite(job.startedAt)
      && typeof job.deadlineAt === 'number' && Number.isFinite(job.deadlineAt)
      ? { updateId: job.updateId, startedAt: job.startedAt, deadlineAt: job.deadlineAt } : null;
  } catch {
    return null;
  }
}

function rememberManagedWatch(job: ManagedWatch | null): void {
  try {
    if (job) window.sessionStorage.setItem(MANAGED_WATCH_KEY, JSON.stringify(job));
    else window.sessionStorage.removeItem(MANAGED_WATCH_KEY);
  } catch { /* Session storage may be unavailable. */ }
}

function settle(record: UpdaterState): boolean {
  if (record.phase === 'failed') {
    fail(record.error ?? 'install failed', {
      errorCode: record.errorCode ?? null,
      rolledBack: record.rolledBack === true,
      fixCommand: record.fixCommand ?? DEFAULT_FIX,
    });
    return true;
  }
  if (record.phase === 'done') {
    set({ stage: 'done', installedVersion: record.installed ?? null, upToDate: record.unchanged === true });
    return true;
  }
  return false;
}

async function watchUpdate(job: UpdateWatch) {
  let misses = 0;
  let reconnecting = false;
  let deadlineAt = job.deadlineAt;
  let remembered = false;
  const belongs = (record: UpdaterState | null): record is UpdaterState => Boolean(record && (
    job.updateId ? record.updateId === job.updateId
      : (record.startedAt ?? 0) >= job.startedAt && record.mode !== 'restart'
  ));
  while (true) {
    if (!remembered && state.managed && job.updateId) {
      rememberManagedWatch({ updateId: job.updateId, startedAt: state.startedAt, deadlineAt });
      remembered = true;
    }
    await sleep(reconnecting ? RECONNECT_POLL_MS : POLL_MS);
    const live = job.statusPort !== null && misses < MAX_STATUS_MISSES
      ? await readLiveState(job.statusPort) : null;
    misses = live ? 0 : misses + 1;
    const persisted = await readRecordedState(job.updateId);
    const record = belongs(persisted.state) ? persisted.state : belongs(live) ? live : null;
    set({ live: Boolean(record), logPath: persisted.logPath ?? state.logPath,
      ...(record && progressFromRecord(record)) });
    reconnecting = state.managed && !persisted.reachable;
    if (record) {
      if (state.managed && record.deadlineAt && persisted.serverTime !== undefined) {
        // Translate a fresh server deadline to the browser clock on every poll.
        deadlineAt = Date.now() + record.deadlineAt - persisted.serverTime;
      }
      // Tagged jobs report completion only after validating the replacement.
      if (job.updateId || job.legacyBefore === undefined || record.phase === 'failed') {
        if (settle(record)) {
          if (remembered) rememberManagedWatch(null);
          return;
        }
      }
    }
    if (!job.updateId && job.legacyBefore !== undefined) {
      const health = await readHealth();
      if (health?.pid != null && health.pid !== job.legacyBefore?.pid
          && (!record || record.phase === 'done')) {
        settle({
          phase: 'done', installed: health.version ?? undefined,
          unchanged: health.version != null && health.version === job.legacyBefore?.version,
        });
        return;
      }
    }
    if (Date.now() >= deadlineAt) {
      if (!state.managed) {
        fail('timeout');
        return;
      }
      if (persisted.reachable) {
        set({ stage: 'unconfirmed', download: null });
        if (remembered) rememberManagedWatch(null);
        return;
      }
      // An unreachable status endpoint says nothing about the updater's result.
      // Keep polling the same managed job until the connection returns.
    }
  }
}

export async function startSelfUpdate(): Promise<void> {
  if (running) return;
  running = true;
  set({ ...IDLE, visible: true, stage: 'preparing', startedAt: Date.now() });

  try {
    const recorded = await readRecordedState();
    set({
      baselineMs: recorded.state?.installMs ?? recorded.state?.prevInstallMs ?? null,
      logPath: recorded.logPath,
    });
    const before = await readHealth();
    const res = await fetch('/api/update', {
      method: 'POST', headers: { 'X-Cockpit-Update-Protocol': '2' },
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      mode?: string;
      updateId?: string;
      startedAt?: number;
      deadlineAt?: number;
      statusPort?: number | null;
      logPath?: string;
    };
    if (!res.ok) {
      fail(body.error ?? `HTTP ${res.status}`);
      return;
    }
    set({ logPath: body.logPath ?? state.logPath, managed: body.mode === 'managed' });
    await watchUpdate({
      updateId: body.updateId, startedAt: (recorded.state?.startedAt ?? 0) + 1,
      statusPort: body.statusPort ?? null,
      deadlineAt: Date.now() + (body.deadlineAt && body.startedAt
        ? body.deadlineAt - body.startedAt : LEGACY_WAIT_MS),
      legacyBefore: before,
    });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  } finally {
    running = false;
  }
}

/** Reattach on reload using the deadline and identity of the persisted job. */
export async function restoreUpdateProgress(): Promise<void> {
  if (running || state.visible) return;
  const remembered = readManagedWatch();
  if (remembered) {
    running = true;
    set({ ...IDLE, visible: true, managed: true, startedAt: remembered.startedAt });
    try {
      await watchUpdate({ ...remembered, statusPort: null });
    } finally {
      running = false;
    }
    return;
  }

  const { state: recorded, logPath, serverTime } = await readRecordedState();
  if (running || state.visible || !recorded?.phase || recorded.mode === 'restart' || recorded.phase === 'done') return;
  const startedAt = recorded.startedAt ?? 0;
  const baselineMs = recorded.installMs ?? recorded.prevInstallMs ?? null;

  if (recorded.phase === 'failed') {
    let seenAt = 0;
    try { seenAt = Number(window.localStorage.getItem(SEEN_KEY)) || 0; } catch { /* private mode */ }
    if ((recorded.finishedAt ?? 0) <= seenAt) return;
    set({ ...IDLE, visible: true, startedAt, baselineMs, logPath });
    settle(recorded);
    return;
  }

  const now = Date.now();
  const elapsed = (serverTime ?? now) - startedAt;
  const deadlineAt = now + (recorded.deadlineAt ?? startedAt + LEGACY_WAIT_MS) - (serverTime ?? now);
  if (!startedAt || (now > deadlineAt && elapsed > STALE_MS)) return;
  running = true;
  set({ ...IDLE, ...progressFromRecord(recorded), visible: true, live: true, startedAt: now - elapsed, baselineMs, logPath });
  try {
    await watchUpdate({ updateId: recorded.updateId, startedAt, deadlineAt, statusPort: null });
  } finally {
    running = false;
  }
}
