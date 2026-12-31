/** The credential of a session on another computer (PDR-0016): what it opens at the request gate, and when it ends. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_ACCESS_FILE_NAME, SESSION_ACCESS_IDLE_MS, issueSessionAccess, listSessionAccess, loadSessionAccess, revokeSessionAccess,
} from '../../packages/shared/utils/src/sessionAccess.mjs';
import { DOMAINS, remoteEndpoints } from '../../bin/cli/registry.mjs';
import { createRequestGate } from './auth';

const home = mkdtempSync(join(tmpdir(), 'cockpit-session-access-'));
const TOKEN = 'the-access-token';
beforeEach(async () => {
  vi.stubEnv('COCKPIT_TOKEN', TOKEN);
  await loadSessionAccess(home);
  await revokeSessionAccess();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

const request = (method: string, url: string, headers: Record<string, string> = {}, remoteAddress = '100.64.0.9') =>
  ({ method, url, headers: { host: 'studio.example.ts.net', ...headers }, socket: { remoteAddress, localAddress: '100.64.0.1' } }) as unknown as IncomingMessage;
const bearer = (credential: string) => ({ authorization: `Bearer ${credential}` });
const concrete = (path: string) => path.replace(/\[[^\]]+\]/g, '00000000-0000-4000-8000-000000000000');

describe('session access at the gate', () => {
  it('opens every endpoint of the remote commands and none of any other command', async () => {
    const gate = createRequestGate();
    const { credential } = await issueSessionAccess('laptop');
    const open = new Set(remoteEndpoints().map((e) => `${e.method} ${e.path}`));
    for (const e of remoteEndpoints()) {
      expect(gate(request(e.method, `${concrete(e.path)}?x=1`, bearer(credential)), false, false), e.path)
        .toMatchObject({ action: 'pass', local: false, authenticatedUpdate: false, sessionOf: 'laptop' });
    }
    const others = DOMAINS.filter((d) => !d.remote).flatMap((d) => [...d.collection, ...d.instance]).flatMap((v) => (v.endpoint ? [v.endpoint] : []))
      .filter((e) => !open.has(`${e.method} ${e.path}`));
    expect(others.length).toBeGreaterThan(50);
    for (const e of [...others, ...['/api/settings', '/api/session-access', '/api/machines', '/api/on/x/api/overview', '/api/remote-access', '/api/file', '/', '/apps/local/x.html']
      .flatMap((path) => ['GET', 'POST', 'DELETE'].map((method) => ({ method, path })))]) {
      expect(gate(request(e.method, concrete(e.path), bearer(credential)), false, false).action, `${e.method} ${e.path}`).toBe('forbidden');
    }
  });

  it('cannot be widened by the way a path is written, the method, an upgrade, or a tunnel to loopback', async () => {
    const gate = createRequestGate();
    const { credential } = await issueSessionAccess('laptop');
    for (const url of [
      '/api/overview/', '/api/overview/../settings', '/api/overview/%2e%2e/settings', '/api//overview', '/API/overview', '/api/overview;x',
      '/api/session/../settings/fork', '/api/session/a%2Fb/fork', '//api/overview', 'http://x/api/overview', '/api/overview#/x',
    ]) expect(gate(request('GET', url, bearer(credential)), false, false).action, url).toBe('forbidden');
    expect(gate(request('DELETE', '/api/overview', bearer(credential)), false, false).action).toBe('forbidden');
    expect(gate(request('GET', '/api/overview', bearer(credential)), false, true).action).toBe('forbidden');
    const tunnel = (url: string) => gate(request('GET', url, { ...bearer(credential), host: 'localhost' }, '127.0.0.1'), false, false);
    expect(tunnel('/api/settings').action).toBe('forbidden');
    expect(tunnel('/api/overview')).toMatchObject({ action: 'pass', local: false });
    // Nor does the access token beside it.
    expect(gate(request('GET', '/api/settings', { ...bearer(credential), cookie: `cockpit_token=${TOKEN}` }), false, false).action).toBe('forbidden');
  });

  it('is refused at once when taken back, and the address it came from is not blocked for it', async () => {
    const gate = createRequestGate();
    const one = await issueSessionAccess('laptop');
    const two = await issueSessionAccess('laptop');
    await revokeSessionAccess(one.id);
    const use = (credential: string) => gate(request('GET', '/api/overview', bearer(credential)), false, false).action;
    for (let i = 0; i < 20; i++) expect(use(one.credential)).toBe('deny');
    expect(use(two.credential)).toBe('pass');
    expect(gate(request('GET', '/api/settings', { cookie: `cockpit_token=${TOKEN}` }), false, false).action).toBe('pass');
  });

  it('ends after a day without use, and use keeps it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const gate = createRequestGate();
    const { credential } = await issueSessionAccess('laptop');
    const use = () => gate(request('GET', '/api/overview', bearer(credential)), false, false).action;
    for (let day = 0; day < 3; day++) {
      vi.setSystemTime(Date.now() + SESSION_ACCESS_IDLE_MS - 1000);
      expect(use()).toBe('pass');
    }
    vi.setSystemTime(Date.now() + SESSION_ACCESS_IDLE_MS);
    expect(listSessionAccess()).toEqual([]);
    expect(use()).toBe('deny');
  });

  it('survives a restart; the file does not hold the credential', async () => {
    const { id, credential } = await issueSessionAccess('laptop');
    await loadSessionAccess(home);
    expect(createRequestGate()(request('GET', '/api/overview', bearer(credential)), false, false).action).toBe('pass');
    expect(listSessionAccess()).toMatchObject([{ id, label: 'laptop' }]);
    expect(readFileSync(join(home, SESSION_ACCESS_FILE_NAME), 'utf8')).not.toContain(credential.slice(-64));
  });
});
