import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('waits for this update to finish and ignores a different job', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let record = { updateId: 'earlier', phase: 'done', installed: '1.1.9' };
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith('/api/update-state')) return Response.json({ state: record });
    return Response.json({ updateId: 'current', statusPort: null, startedAt, deadlineAt: startedAt + 900_000 });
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
});

it('keeps following an update started from another machine while the server is away', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let reachable = true;
  let phase = 'installing';
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/update') {
      return Response.json({ updateId: 'job', statusPort: null, startedAt, deadlineAt: startedAt + 5000 });
    }
    if (url === '/api/update-state') return Response.json({ state: null });
    // Never the loopback status port: that would be the reader's own machine.
    expect(url).toBe('/api/update-state?job=job');
    if (!reachable) throw new TypeError('Lost connection');
    return Response.json({ state: { updateId: 'job', phase, installed: '1.2.0' } });
  });
  vi.stubGlobal('fetch', fetch);
  const progress = await import('./updateProgressStore');
  const run = progress.startSelfUpdate();
  await vi.advanceTimersByTimeAsync(1000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'installing', live: true, remote: true });

  reachable = false;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'installing', live: false, error: null });

  reachable = true;
  phase = 'done';
  await vi.advanceTimersByTimeAsync(5000);
  await run;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'done', installedVersion: '1.2.0' });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/update')).toHaveLength(1);
});

it('reattaches after a reload and tells an expired record from a reported failure', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  const record = { updateId: 'job', phase: 'installing', startedAt, deadlineAt: startedAt + 2000 };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: record, serverTime: Date.now() })));
  const progress = await import('./updateProgressStore');
  const restored = progress.restoreUpdateProgress();
  await vi.advanceTimersByTimeAsync(2000);
  await restored;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'unconfirmed', error: null });
});

it('keeps waiting after a reload when the server is away past the deadline', async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let reachable = true;
  let phase = 'installing';
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!reachable) throw new TypeError('Lost connection');
    const state = { updateId: 'job', phase, installed: '1.2.0', startedAt, deadlineAt: startedAt + 5000 };
    return Response.json({ state, serverTime: Date.now() });
  }));
  const progress = await import('./updateProgressStore');
  const restored = progress.restoreUpdateProgress();
  await vi.advanceTimersByTimeAsync(1000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'installing', live: true });

  reachable = false;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'installing', live: false, error: null });

  reachable = true;
  phase = 'done';
  await vi.advanceTimersByTimeAsync(5000);
  await restored;
  expect(progress.getUpdateProgress()).toMatchObject({ stage: 'done', installedVersion: '1.2.0' });
});
