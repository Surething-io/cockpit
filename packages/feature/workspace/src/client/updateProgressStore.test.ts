import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('waits for this update to finish and ignores a different job and the replacement PID', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let record = { updateId: 'earlier', phase: 'done', installed: '1.1.9' };
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith('/api/update-state')) return Response.json({ state: record });
    if (url === '/api/health') return Response.json({ pid: 2, version: '1.2.0' });
    return Response.json({ updateId: 'current', deadlineAt: startedAt + 900_000 }, { status: 202 });
  });
  vi.stubGlobal('fetch', fetch);
  const progress = await import('./updateProgressStore');
  const run = progress.startSelfUpdate();
  await vi.advanceTimersByTimeAsync(1000);
  expect(progress.getUpdateProgress().stage).not.toBe('done');
  record = { updateId: 'current', phase: 'restarting', installed: '1.2.1' };
  await vi.advanceTimersByTimeAsync(1000);
  expect(progress.getUpdateProgress().stage).toBe('restarting');
  record = { ...record, phase: 'done' };
  await vi.advanceTimersByTimeAsync(1000);
  await run;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'done', installedVersion: '1.2.1' });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/health')).toHaveLength(1);
});

it('follows a managed download past its original deadline and resumes the same job after disconnecting', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let reachable = true;
  let phase = 'downloading';
  let deadlineAt = startedAt + 8000;
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/update') {
      return Response.json({ updateId: 'managed-job', mode: 'managed', startedAt, deadlineAt: startedAt + 2000 }, { status: 202 });
    }
    if (url === '/api/health') return Response.json({ pid: 2, version: '1.1.9' });
    if (url === '/api/update-state') return Response.json({ state: null });
    expect(url).toBe('/api/update-state?job=managed-job');
    if (!reachable) throw new TypeError('Lost connection');
    return Response.json({
      serverTime: Date.now(),
      state: {
        updateId: 'managed-job', mode: 'managed', phase, deadlineAt, installed: '1.2.0',
        download: { receivedBytes: 2400, totalBytes: null, bytesPerSecond: 300 },
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const progress = await import('./updateProgressStore');
  const run = progress.startSelfUpdate();
  await vi.advanceTimersByTimeAsync(3000);
  expect(progress.getUpdateProgress()).toMatchObject({
    stage: 'downloading', live: true, download: { receivedBytes: 2400, totalBytes: null, bytesPerSecond: 300 },
  });

  reachable = false;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'downloading', live: false, error: null });

  reachable = true;
  phase = 'verifying';
  deadlineAt = Date.now() + 10_000;
  await vi.advanceTimersByTimeAsync(5000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'verifying', live: true, download: null });

  phase = 'done';
  await vi.advanceTimersByTimeAsync(1000);
  await run;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'done', installedVersion: '1.2.0' });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/update')).toHaveLength(1);
});

it('reattaches to a managed download after reload and surfaces the recorded stall', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now() - 20 * 60_000;
  const download = { receivedBytes: 200, totalBytes: 1000, bytesPerSecond: 40 };
  let phase = 'downloading';
  const fetch = vi.fn(async () => Response.json({
    serverTime: Date.now(),
    state: {
      updateId: 'managed-job', mode: 'managed', phase, startedAt, deadlineAt: Date.now() + 900_000,
      download: phase === 'downloading' ? download : null,
      errorCode: phase === 'failed' ? 'download-stalled' : undefined,
    },
  }));
  vi.stubGlobal('fetch', fetch);
  const progress = await import('./updateProgressStore');
  const restored = progress.restoreUpdateProgress();
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'downloading', download });

  phase = 'failed';
  await vi.advanceTimersByTimeAsync(1000);
  await restored;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'failed', errorCode: 'download-stalled', download: null });
  expect(fetch).toHaveBeenLastCalledWith('/api/update-state?job=managed-job', expect.anything());
});

it('distinguishes an expired managed record from a reported failure', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  const record = { updateId: 'managed-job', mode: 'managed', phase: 'installing', startedAt, deadlineAt: startedAt + 2000 };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: record, serverTime: Date.now() })));
  const progress = await import('./updateProgressStore');
  const restored = progress.restoreUpdateProgress();
  await vi.advanceTimersByTimeAsync(2000);
  await restored;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'unconfirmed', error: null });
});

it('restores the tab’s own managed job when it reloads without a connection', async () => {
  vi.useFakeTimers();
  const stored = new Map<string, string>();
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  const startedAt = Date.now();
  let reachable = false;
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/update') {
      return Response.json({ updateId: 'our-job', mode: 'managed', startedAt, deadlineAt: startedAt + 2000 }, { status: 202 });
    }
    if (url === '/api/health') return Response.json({ pid: 2 });
    if (url === '/api/update-state') return Response.json({ state: { updateId: 'another-job', phase: 'done' } });
    if (!reachable) throw new TypeError('Lost connection');
    return Response.json({ state: { updateId: 'our-job', mode: 'managed', phase: 'done', installed: '1.2.0' } });
  });
  vi.stubGlobal('fetch', fetch);
  const beforeReload = await import('./updateProgressStore');
  void beforeReload.startSelfUpdate();
  await vi.advanceTimersByTimeAsync(1);
  expect(stored.size).toBe(1);

  vi.clearAllTimers();
  vi.resetModules();
  const afterReload = await import('./updateProgressStore');
  const restored = afterReload.restoreUpdateProgress();
  await vi.advanceTimersByTimeAsync(3000);
  expect(afterReload.getUpdateProgress()).toMatchObject({ stage: 'preparing', visible: true, live: false });
  expect(fetch).toHaveBeenLastCalledWith('/api/update-state?job=our-job', expect.anything());

  reachable = true;
  await vi.advanceTimersByTimeAsync(5000);
  await restored;
  expect(afterReload.getUpdateProgress()).toMatchObject({ stage: 'done', installedVersion: '1.2.0' });
  expect(stored.size).toBe(0);
});
