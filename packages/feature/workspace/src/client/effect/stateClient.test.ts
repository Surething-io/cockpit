import { afterEach, expect, it, vi } from 'vitest';
import { Effect } from 'effect';
import { loadProjectState } from './stateClient';
import * as agent from '@cockpit/feature-agent';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it('hydrates titles from the session-list response before returning the restored project', async () => {
  const titles = [{ cwd: '/bootstrap', sessionId: 'cached', title: 'Cached subject', defaultTitle: 'Cached subject', customTitle: null, titleRevision: 1 }];
  const state = { sessions: ['cached'], activeSessionId: 'cached', sessionTitles: titles };
  const accept = vi.spyOn(agent, 'acceptSessionTitles');
  const fetch = vi.fn(async () => Response.json(state));
  vi.stubGlobal('fetch', fetch);
  for (let i = 0; i < 3; i++) expect(await Effect.runPromise(loadProjectState('/bootstrap'))).toEqual(state);
  expect(accept).toHaveBeenCalledWith(titles);
  expect(accept).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls).toHaveLength(3);
});
