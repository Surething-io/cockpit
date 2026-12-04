import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { initializeAccessToken, remoteAccessTokenPath } from '@cockpit/shared-utils/remoteAccess';

const home = mkdtempSync(join(tmpdir(), 'cockpit-remote-access-'));
let route: typeof import('./remote-access');
let mobileLink: typeof import('./mobileLink');
let access: ReturnType<typeof import('../../../../../../src/lib/auth').createAccessGate>;

const request = (method: string, local = true) => new Request('http://localhost/api/remote-access', {
  method,
  headers: { 'x-cockpit-local': local ? '1' : '0' },
});
const direct = {
  url: '/', remoteAddr: '127.0.0.1', cookieHeader: undefined, authHeader: undefined,
  forwarded: undefined, isWs: false, isHttps: false,
};
const forwarded = { ...direct, forwarded: '100.64.0.2', forwardedFor: '100.64.0.2', isHttps: true };

beforeAll(async () => {
  vi.stubEnv('COCKPIT_HOME', home);
  vi.stubEnv('COCKPIT_TOKEN', '');
  route = await import('./remote-access');
  mobileLink = await import('./mobileLink');
  access = (await import('../../../../../../src/lib/auth')).createAccessGate();
  await initializeAccessToken(home);
});

afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await initializeAccessToken(home);
  vi.unstubAllEnvs();
});

it('keeps the new credential private and pending until the next server boot', async () => {
  expect((await route.POST(request('POST', false))).status).toBe(403);
  const generated = await route.POST(request('POST'));
  const { token } = await generated.json();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(generated.headers.get('cache-control')).toBe('no-store');
  if (process.platform !== 'win32') expect(statSync(remoteAccessTokenPath(home)).mode & 0o777).toBe(0o600);
  expect(await (await route.GET(request('GET', false))).json()).toBeNull();
  expect(await (await route.GET(request('GET'))).json()).toMatchObject({ token, pending: true });
  expect(await (await mobileLink.GET(request('GET'))).json()).toEqual({ token: null });
  expect(access(forwarded).action).toBe('pass');

  await initializeAccessToken(home);
  expect(await (await mobileLink.GET(request('GET'))).json()).toEqual({ token });
  expect(access(direct).action).toBe('pass');
  expect(access(forwarded).action).toBe('deny');
  expect(access({ ...forwarded, authHeader: `Bearer ${token}` }).action).toBe('pass');

  const replaced = await (await route.POST(request('POST'))).json();
  expect(replaced.token).not.toBe(token);
  expect(await (await route.POST(request('POST'))).json()).toEqual(replaced);
  expect(access({ ...forwarded, authHeader: `Bearer ${token}` }).action).toBe('pass');
  await initializeAccessToken(home);
  expect(access({ ...forwarded, authHeader: `Bearer ${token}` }).action).toBe('deny');
  expect(access({ ...forwarded, authHeader: `Bearer ${replaced.token}` }).action).toBe('pass');
});

it('keeps a launch-configured token authoritative', async () => {
  vi.stubEnv('COCKPIT_TOKEN', 'configured-in-launcher');
  expect(await (await route.GET(request('GET'))).json()).toMatchObject({
    token: 'configured-in-launcher', external: true, pending: false,
  });
  expect((await route.POST(request('POST'))).status).toBe(403);
});

it('consumes the handoff credential for this boot and leaves the saved credential available for a later boot', async () => {
  vi.stubEnv('COCKPIT_TOKEN', '');
  const stored = (await (await route.GET(request('GET'))).json()).token;
  const snapshot = 'a'.repeat(64);
  vi.stubEnv('COCKPIT_HANDOFF_TOKEN', snapshot);
  await initializeAccessToken(home);
  expect(process.env.COCKPIT_HANDOFF_TOKEN).toBeUndefined();
  expect(await (await route.GET(request('GET'))).json()).toMatchObject({
    token: stored, activeToken: snapshot, pending: true, external: false,
  });
  expect(access({ ...forwarded, authHeader: `Bearer ${snapshot}` }).action).toBe('pass');
  await initializeAccessToken(home);
  expect(await (await mobileLink.GET(request('GET'))).json()).toEqual({ token: stored });
});
