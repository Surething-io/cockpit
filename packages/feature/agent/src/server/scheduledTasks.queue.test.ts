/**
 * A task that comes due while its session is busy waits in that session's own
 * queue (server/sessionQueue.ts) and is judged by its own turn: never by the
 * turn before it, never by the one after it.
 *
 * Real orchestrator, run hub and queue; the engine is fake and tool-call snapshots are off.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RunCtx } from './engines/types';
import type { ScheduledTask } from './scheduledTasks';

interface Turn { ctx: RunCtx; finish(): void; fail(error: string): void }
const engine = vi.hoisted(() => ({
  turns: [] as unknown[],
  preflight: null as null | (() => Promise<{ ok: true } | { ok: false; status: number; error: string }>),
}));
const turns = engine.turns as Turn[];

vi.mock('./engines/registry', () => {
  const spec = {
    name: 'claude',
    preflight: async () => (engine.preflight ? engine.preflight() : { ok: true }),
    runner: {
      run: (ctx: RunCtx) => new Promise<void>((resolve, reject) => {
        engine.turns.push({ ctx, finish: resolve, fail: (error: string) => reject(new Error(error)) });
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    },
  };
  return { getEngineSpec: () => spec, ENGINE_IDS: ['claude'] };
});

// Every run start would launch git in the background to snapshot `home`, and nothing here
// waits for it: it could still be writing there when afterAll deletes the directory.
vi.mock('./snapshot/hook', () => ({ snapshotOnRunStart: () => {}, snapshotOnRunEvent: () => {} }));

let home: string;
let file: string;
let manager: typeof import('./scheduledTasks')['scheduledTaskManager'];
let queue: typeof import('./sessionQueue');
let hub: typeof import('./sessionRunHub');
let dispatchChat: typeof import('./engines/orchestrator')['dispatchChat'];
let getEngineSpec: typeof import('./engines/registry')['getEngineSpec'];
let sessionFile: (sid: string) => string;

/** What a restarted process has: a new manager, no queue. */
async function boot() {
  vi.resetModules();
  delete (globalThis as { __scheduledTaskManager?: unknown }).__scheduledTaskManager;
  manager = (await import('./scheduledTasks')).scheduledTaskManager;
  queue = await import('./sessionQueue');
  hub = await import('./sessionRunHub');
  ({ dispatchChat } = await import('./engines/orchestrator'));
  ({ getEngineSpec } = await import('./engines/registry'));
  const { getClaudeSessionPath } = await import('@cockpit/shared-utils');
  sessionFile = (id) => getClaudeSessionPath(home, id);
  await manager.init();
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-task-queue-'));
  vi.stubEnv('COCKPIT_HOME', home);
  file = join(home, 'scheduled-tasks.json');
  await boot();
});
afterAll(() => {
  vi.unstubAllEnvs();
  // Global-state writes of the last run may still be landing.
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** Ends as soon as it is so; this long only on a CI machine that is starved of CPU. */
const WAIT = { timeout: 15_000 };
// Longer than a wait: one that outlives its test would act on the next test's session.
vi.setConfig({ testTimeout: 30_000 });

let n = 0;
let sid = '';
beforeEach(() => {
  sid = `session-${++n}`;
  mkdirSync(dirname(sessionFile(sid)), { recursive: true });
  writeFileSync(sessionFile(sid), '{}\n');
  turns.length = 0;
  engine.preflight = null;
});
afterEach(async () => {
  engine.preflight = null;
  for (const t of await manager.getTasks()) await manager.deleteTask(t.id);
  queue.editQueue(sid, { action: 'clear' });
  hub.requestStop(sid);
  await vi.waitFor(() => expect(hub.isSessionBusy(sid)).toBe(false), WAIT);
});

const make = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: `task-${n}`, cwd: home, tabId: 'tab', sessionId: sid, engine: 'claude', message: 'patrol',
  type: 'once', delayMinutes: 1, nextFireTime: Date.now() + 20, paused: false, createdAt: Date.now(), ...over,
});
const hourly = (over: Partial<ScheduledTask> = {}) =>
  make({ type: 'interval', delayMinutes: undefined, intervalMinutes: 60, ...over });
/** A recurring task skips a time that has passed, as 20 ms easily have: its time comes here, not by the clock. */
async function add(task: ScheduledTask) {
  if (task.type === 'once') return void await manager.addTask(task);
  const nextFireTime = Date.now() + 3_600_000;
  await manager.addTask({ ...task, nextFireTime });
  const { runTask } = manager as unknown as { runTask(id: string, e: string, d?: number): Promise<void> };
  void runTask.call(manager, task.id, 'due', nextFireTime);
}
const stored = () => (JSON.parse(readFileSync(file, 'utf-8')) as ScheduledTask[]).find((t) => t.id === `task-${n}`);
const settled = () => vi.waitFor(() => {
  const t = stored()!;
  expect(t.lastResult).toBeDefined();
  expect(t.firingSince).toBeUndefined();
  return t;
}, WAIT);
const waiting = () => queue.viewQueue(sid).items.map((item) => item.text);
const prompts = () => turns.map((t) => t.ctx.prompt);
const started = (count: number) => vi.waitFor(() => expect(turns).toHaveLength(count), WAIT);
/** The user's own turn, already running in the task's session. */
async function busy() {
  expect((await dispatchChat(getEngineSpec('claude')!, { prompt: 'by hand', sessionId: sid, cwd: home })).ok).toBe(true);
  await started(1);
}
async function queued(task: ScheduledTask) {
  await add(task);
  await vi.waitFor(() => {
    expect(waiting()).toEqual([task.message]);
    expect(stored()!.queuedSince).toEqual(expect.any(Number));
  }, WAIT);
}

describe('a task due while its session is busy', () => {
  it('waits in the session\'s queue, then runs with its own parameters and succeeds', async () => {
    const { setSessionNoHistory } = await import('./sessionNoHistory');
    await setSessionNoHistory(home, sid, true);
    await busy();
    await queued(make({ model: 'model-x' }));
    expect(stored()!.lastResult).toBeUndefined();

    turns[0].finish();
    await started(2);
    expect(turns[1].ctx).toMatchObject({ prompt: 'patrol', sessionId: sid, params: { model: 'model-x', noHistory: true } });
    // The turn before it ended well; that is not this task's result.
    await vi.waitFor(() => expect(stored()!.queuedSince).toBeUndefined(), WAIT);
    expect(stored()).toMatchObject({ firingSince: expect.any(Number), completed: true });
    expect(stored()!.lastResult).toBeUndefined();

    turns[1].finish();
    expect(await settled()).toMatchObject({ lastResult: 'success', completed: true, unread: true });
    expect(turns).toHaveLength(2);
  });

  it('is judged by its own turn when that one fails, and says why', async () => {
    await busy();
    await queued(make());
    turns[0].finish();
    await started(2);
    turns[1].fail('model exploded');
    const t = await settled();
    expect(t.lastResult).toBe('error');
    expect(t.lastError).toContain('model exploded');
  });

  it('is not judged by the message that runs right after it', async () => {
    await busy();
    await queued(make());
    queue.enqueue({ key: sid, cwd: home, messages: [{ text: 'next', engine: 'claude' }], afterLiveRun: true });
    turns[0].finish();
    await started(2);
    turns[1].finish();
    await started(3);
    expect(prompts()[2]).toBe('next');
    // 'next' is still running.
    expect((await settled()).lastResult).toBe('success');
    turns[2].finish();
  });

  it.each(['failed', 'stopped'] as const)('stays queued behind a turn that %s, until the queue is resumed', async (how) => {
    await busy();
    await queued(make());
    if (how === 'failed') turns[0].fail('boom');
    else hub.requestStop(sid);
    await vi.waitFor(() => expect(queue.viewQueue(sid).paused).not.toBeNull(), WAIT);
    expect(stored()!.queuedSince).toEqual(expect.any(Number));
    expect(stored()!.lastResult).toBeUndefined();
    queue.editQueue(sid, { action: 'resume' });
    await started(2);
    turns[1].finish();
    expect((await settled()).lastResult).toBe('success');
  });

  it('queues when the session is taken between the check and the start', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = vi.fn();
    engine.preflight = async () => { entered(); await gate; return { ok: true }; };
    await manager.addTask(make());
    await vi.waitFor(() => expect(entered).toHaveBeenCalled(), WAIT);
    engine.preflight = null;
    await busy();
    release();
    await vi.waitFor(() => expect(waiting()).toEqual(['patrol']), WAIT);
    turns[0].finish();
    await started(2);
    turns[1].finish();
    expect((await settled()).lastResult).toBe('success');
  });

  it('starts at once when the session is free again by the time it is queued', async () => {
    let calls = 0;
    engine.preflight = async () => (++calls === 1 ? { ok: false, status: 409, error: 'run already active' } : { ok: true });
    await manager.addTask(make());
    await started(1);
    turns[0].finish();
    expect(await settled()).toMatchObject({ lastResult: 'success', completed: true });
    expect(turns).toHaveLength(1);
  });

  it('stays in its session while a "No history context" turn has the transcript moved aside', async () => {
    await busy();
    rmSync(sessionFile(sid));
    await queued(make());
    expect(turns).toHaveLength(1);
    expect(stored()!.sessionId).toBe(sid);
  });

  it('counts the run\'s time limit from the start of its turn, not from queueing', async () => {
    const realNow = Date.now;
    let shift = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
    try {
      await busy();
      await queued(make());
      shift = 90 * 60_000; // waited longer than a run may take
      turns[0].finish();
      await started(2);
      await new Promise((r) => setTimeout(r, 700)); // past one poll
      expect(stored()!.lastResult).toBeUndefined();
      shift += 61 * 60_000;
      const t = await settled();
      expect(t.lastResult).toBe('error');
      expect(t.lastError).toContain('timed out');
    } finally {
      clock.mockRestore();
    }
  });

  it('takes the same path for "run now"', async () => {
    await busy();
    await manager.addTask(hourly({ nextFireTime: Date.now() + 3600_000 }));
    const next = stored()!.nextFireTime;
    await manager.triggerTask(`task-${n}`);
    await vi.waitFor(() => expect(waiting()).toEqual(['patrol']), WAIT);
    turns[0].finish();
    await started(2);
    turns[1].finish();
    expect(await settled()).toMatchObject({ lastResult: 'success', nextFireTime: next });
  });

  it('records a refused dispatch as an error with its reason and lets the queue go on', async () => {
    await busy();
    await queued(make());
    queue.enqueue({ key: sid, cwd: home, messages: [{ text: 'next', engine: 'claude' }], afterLiveRun: true });
    let calls = 0;
    engine.preflight = async () => (++calls === 1 ? { ok: false, status: 400, error: 'no API key' } : { ok: true });
    turns[0].finish();
    const t = await settled();
    expect(t.lastResult).toBe('error');
    expect(t.lastError).toContain('no API key');
    await started(2);
    expect(prompts()[1]).toBe('next');
  });
});

describe('while a task is queued', () => {
  it('a recurring task never piles up, by schedule or by hand', async () => {
    await busy();
    await queued(hourly());
    const { nextFireTime, id } = stored()!;
    const { runTask } = manager as unknown as { runTask(id: string, e: string, d?: number): Promise<void> };
    await runTask.call(manager, id, 'due', nextFireTime);
    await runTask.call(manager, id, 'trigger');
    expect(waiting()).toEqual(['patrol']);
    turns[0].finish();
    await started(2);
    turns[1].finish();
    const t = await settled();
    expect(t.lastResult).toBe('success');
    expect(t.nextFireTime).toBeGreaterThan(Date.now());
    expect(turns).toHaveLength(2);
  });

  it('removing its message cancels that run: neither success nor failure', async () => {
    await busy();
    await queued(hourly({ consecutiveFailures: 2 }));
    queue.editQueue(sid, { action: 'remove', id: queue.viewQueue(sid).items[0].id });
    const t = await settled();
    expect(t).toMatchObject({ lastResult: 'cancelled', paused: false, consecutiveFailures: 2 });
    expect(t.unread).toBeFalsy();
    expect(t.nextFireTime).toBeGreaterThan(Date.now());
  });

  it('clearing the queue finishes a one-off as cancelled, not to be sent again', async () => {
    await busy();
    await queued(make());
    queue.editQueue(sid, { action: 'clear' });
    expect(await settled()).toMatchObject({ lastResult: 'cancelled', completed: true });
    turns[0].finish();
    await new Promise((r) => setTimeout(r, 100));
    expect(turns).toHaveLength(1);
  });

  it('pausing takes it out of the queue; resuming schedules it again', async () => {
    await busy();
    await queued(make());
    await manager.pauseTask(`task-${n}`);
    expect(waiting()).toEqual([]);
    expect(stored()).toMatchObject({ paused: true });
    turns[0].finish();
    await new Promise((r) => setTimeout(r, 100));
    expect(turns).toHaveLength(1);
    const t = stored()!;
    expect(t.firingSince).toBeUndefined();
    expect(t.queuedSince).toBeUndefined();
    expect(t.lastResult).toBeUndefined();
    expect((await manager.resumeTask(t.id))!.nextFireTime).toBeGreaterThan(Date.now());
  });

  it('deleting takes it out of the queue', async () => {
    await busy();
    await queued(make());
    await manager.deleteTask(`task-${n}`);
    expect(waiting()).toEqual([]);
    turns[0].finish();
    await new Promise((r) => setTimeout(r, 100));
    expect(turns).toHaveLength(1);
  });

  it('a new prompt is what runs; a new schedule or session replaces the queued run', async () => {
    await busy();
    await queued(make());
    const id = `task-${n}`;
    await manager.updateTask(id, { message: 'patrol v2' });
    expect(waiting()).toEqual(['patrol v2']);

    const later = Date.now() + 3600_000;
    await manager.updateTask(id, { type: 'once', delayMinutes: 60, nextFireTime: later, completed: false });
    expect(waiting()).toEqual([]);
    expect(stored()).toMatchObject({ nextFireTime: later, completed: false });
    expect(stored()!.firingSince).toBeUndefined();

    // Queued again, then moved: it runs in the new session instead.
    await manager.triggerTask(id);
    await vi.waitFor(() => expect(stored()!.queuedSince).toBeDefined(), WAIT);
    const other = `${sid}-other`;
    writeFileSync(sessionFile(other), '{}\n');
    await manager.updateTask(id, { sessionId: other });
    expect(waiting()).toEqual([]);
    expect(stored()!.firingSince).toBeUndefined();
  });

  it('a one-off moved to an idle session runs there at once', async () => {
    await busy();
    await queued(make());
    const other = `${sid}-idle`;
    writeFileSync(sessionFile(other), '{}\n');
    await manager.updateTask(`task-${n}`, { sessionId: other });
    await started(2);
    expect(turns[1].ctx.sessionId).toBe(other);
    turns[1].finish();
    expect((await settled()).lastResult).toBe('success');
  });
});

describe('a restart, which drops the queue', () => {
  it('sends a queued one-off again, exactly once', async () => {
    await busy();
    await queued(make());
    queue.restartForTest();
    turns[0].finish();
    await vi.waitFor(() => expect(hub.isSessionBusy(sid)).toBe(false), WAIT);
    await boot();
    await started(2);
    turns[1].finish();
    expect((await settled()).lastResult).toBe('success');
    expect(prompts()).toEqual(['by hand', 'patrol']);
  });

  it('reports a queued recurring run as missed and keeps the schedule', async () => {
    await busy();
    await queued(hourly());
    queue.restartForTest();
    await boot();
    expect(stored()).toMatchObject({ lastResult: 'missed', unread: true });
    expect(stored()!.firingSince).toBeUndefined();
    expect(stored()!.nextFireTime).toBeGreaterThan(Date.now());
  });

  it('never re-sends a queued run that had already started', async () => {
    await busy();
    await queued(make());
    turns[0].finish();
    await started(2);
    await boot();
    expect(stored()).toMatchObject({ lastResult: 'interrupted', completed: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(turns).toHaveLength(2);
  });
});

describe('a task due while its session is idle', () => {
  it('runs at once, without the queue', async () => {
    await manager.addTask(make());
    await started(1);
    expect(waiting()).toEqual([]);
    expect(stored()!.queuedSince).toBeUndefined();
    turns[0].finish();
    expect(await settled()).toMatchObject({ lastResult: 'success', completed: true });
  });

  it('records a refused dispatch as an error, with the reason', async () => {
    engine.preflight = async () => ({ ok: false, status: 400, error: 'no API key' });
    await manager.addTask(make());
    const t = await settled();
    expect(t.lastResult).toBe('error');
    expect(t.lastError).toContain('no API key');
  });
});
