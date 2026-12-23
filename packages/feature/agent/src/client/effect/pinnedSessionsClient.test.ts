import { afterEach, describe, expect, it, vi } from 'vitest';
import { Effect } from 'effect';
import { changePinnedSessions } from './pinnedSessionsClient';

afterEach(() => vi.unstubAllGlobals());

describe('saving a favorites change', () => {
  it('sends the change alone, not the list this frame holds', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const change = { type: 'reorder', sessionIds: ['b', 'a'] } as const;
    await Effect.runPromise(changePinnedSessions(change));
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ change });
  });

  it('reports a failed write', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    expect((await Effect.runPromiseExit(changePinnedSessions({ type: 'unstar', sessionId: 'a' })))._tag).toBe('Failure');
  });
});
