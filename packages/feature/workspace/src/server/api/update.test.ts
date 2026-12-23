import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const spawnHandoff = vi.hoisted(() => vi.fn());
vi.mock('../processHandoff', () => ({ spawnHandoff, pickFreePort: async () => 4321 }));

const post = async (headers: Record<string, string>) => {
  const { POST } = await import('./update');
  return POST(new Request('http://localhost/api/update', { method: 'POST', headers }));
};

beforeEach(() => {
  vi.stubEnv('COCKPIT_ENV', 'prod');
  vi.stubEnv('COCKPIT_ROOT', '/opt/node/lib/node_modules/@surething/cockpit');
  // The route exits the process once the updater has taken over.
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  // Refuse the handoff, so the route neither exits nor stays "already running".
  spawnHandoff.mockReset().mockRejectedValue(new Error('cannot write here'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('hands over for a local or a signed-in caller and refuses everyone else', async () => {
  expect((await post({})).status).toBe(403);
  expect(spawnHandoff).not.toHaveBeenCalled();

  const local = await post({ 'x-cockpit-local': '1' });
  expect(await local.text()).toContain('cannot write here');
  expect(spawnHandoff).toHaveBeenLastCalledWith(expect.objectContaining({ restartOnly: false, statusPort: 4321 }));

  await post({ 'x-cockpit-local': '0', 'x-cockpit-authenticated-update': '1' });
  // The status port is loopback only, of no use to a remote browser.
  expect(spawnHandoff).toHaveBeenLastCalledWith(expect.objectContaining({ restartOnly: false, statusPort: undefined }));
  expect(spawnHandoff).toHaveBeenCalledTimes(2);
});
