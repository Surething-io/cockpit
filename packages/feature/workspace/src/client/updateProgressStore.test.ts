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
