import { Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';
import { loadProjectSettings, saveProjectSettings } from './projectSettingsClient';

afterEach(() => vi.unstubAllGlobals());

it('shares pending panel reads per project and starts a fresh read after a save', async () => {
  const first = Promise.withResolvers<Response>();
  const request = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json({ settings: { activeView: 'console' } }))
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ settings: { activeView: 'explorer' } }));
  vi.stubGlobal('fetch', request);

  const read = (cwd: string) => Effect.runPromise(loadProjectSettings(cwd));
  const workspace = read('/my project');
  const consoleView = read('/my project');
  await expect(read('/other')).resolves.toEqual({ settings: { activeView: 'console' } });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe('/api/project-settings?cwd=%2Fmy%20project');

  await Effect.runPromise(saveProjectSettings({ cwd: '/my project', settings: { activeView: 'explorer' } }));
  const refreshed = read('/my project');
  const previous = { settings: { activeView: 'agent' } };
  first.resolve(Response.json(previous));
  await expect(Promise.all([workspace, consoleView])).resolves.toEqual([previous, previous]);
  await expect(refreshed).resolves.toEqual({ settings: { activeView: 'explorer' } });
  expect(request).toHaveBeenCalledTimes(4);
});
