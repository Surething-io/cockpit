import { Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';
import { restartServer } from './workspaceClient';

afterEach(() => vi.unstubAllGlobals());

it('waits for the handoff result and gives each restart probe its own timeout', async () => {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ ok: true, pid: 42, updateId: 'restart-test' }))
    .mockResolvedValueOnce(Response.json({ state: { phase: 'restarting' } }))
    .mockResolvedValueOnce(Response.json({ state: { phase: 'done' } }));
  vi.stubGlobal('fetch', fetch);

  await Effect.runPromise(restartServer());
  const [, first, second] = fetch.mock.calls;
  expect(first[0]).toBe('/api/update-state?job=restart-test');
  expect(second[0]).toBe(first[0]);
  expect(second[1].signal).not.toBe(first[1].signal);
});
