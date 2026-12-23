import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { createAccessGate, createRequestGate, type AccessInput, type AuthAuditEvent } from './auth';

const token = 'test-token';
const valid = { authHeader: `Bearer ${token}` };
const invalid = { authHeader: 'Bearer wrong' };

const remote = (overrides: Partial<AccessInput> = {}): AccessInput => ({
  url: '/',
  remoteAddr: '192.0.2.10',
  cookieHeader: undefined,
  authHeader: undefined,
  forwarded: undefined,
  isWs: false,
  isHttps: true,
  ...overrides,
});

const via = (remoteAddr: string, forwardedFor: string, overrides: Partial<AccessInput> = {}) =>
  remote({ remoteAddr, forwarded: forwardedFor, forwardedFor, ...overrides });

beforeEach(() => {
  vi.stubEnv('COCKPIT_TOKEN', token);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('keeps the Tailscale listener private and token-protected for HTTP and WebSocket', () => {
  const check = createRequestGate();
  const request = (headers: IncomingMessage['headers']) => ({
    url: '/', method: 'POST', headers, socket: { remoteAddress: '127.0.0.1' },
  } as IncomingMessage);
  const host = 'cockpit.example.ts.net';
  const proxy = { host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.2' };
  for (const isWs of [false, true]) {
    expect(check(request({ host: '127.0.0.1:3457' }), false, isWs).action).toBe('pass');
    expect(check(request(proxy), false, isWs, true).action).toBe('deny');
    const allowed = { ...proxy, authorization: valid.authHeader, origin: `https://${host}` };
    expect(check(request(allowed), false, isWs, true)).toMatchObject({ action: 'pass', local: false });
    expect(check(request({ host, authorization: valid.authHeader }), false, isWs, true).action).toBe('forbidden');
    expect(check(request({ ...allowed, 'tailscale-funnel-request': '?1' }), false, isWs, true).action).toBe('forbidden');
    expect(check(request({ ...allowed, origin: 'https://unrelated.test' }), false, isWs, true).action).toBe('forbidden');
  }
  vi.stubEnv('COCKPIT_TOKEN', '');
  expect(check(request(proxy), false, false, true).action).toBe('forbidden');
});

it('lets every signed-in remote request update, over HTTP too, and no other', () => {
  const check = createRequestGate();
  const request = (remoteAddress: string, headers: IncomingMessage['headers']) => ({
    url: '/api/update', method: 'POST', headers, socket: { remoteAddress, localAddress: '192.0.2.1' },
  } as IncomingMessage);
  const cookie = `cockpit_token=${token}`;
  const host = '192.0.2.1:3457';
  const update = { action: 'pass', local: false, authenticatedUpdate: true };
  expect(check(request('192.0.2.10', { host, cookie, origin: `http://${host}` }), true, false)).toMatchObject(update);
  expect(check(request('127.0.0.1', {
    host: 'cockpit.example.com', cookie, origin: 'https://cockpit.example.com', 'x-forwarded-proto': 'https',
  }), false, false)).toMatchObject(update);
  expect(check(request('192.0.2.10', { host }), false, false).action).toBe('deny');
  expect(check(request('192.0.2.10', { host, cookie, origin: 'http://unrelated.test' }), false, false).action).toBe('forbidden');
  // Without a token nobody has signed in, so an open listener does not qualify.
  vi.stubEnv('COCKPIT_TOKEN', '');
  expect(check(request('192.0.2.10', { host }), false, false)).toMatchObject({ action: 'pass', authenticatedUpdate: false });
});

describe('createAccessGate', () => {
  it('requires a token on a dedicated network listener even for a local TCP peer', () => {
    const check = createAccessGate();
    const local = remote({ remoteAddr: '127.0.0.1' });
    expect(check(local).action).toBe('pass');
    expect(check({ ...local, direct: true }).action).toBe('deny');
    expect(check({ ...local, ...valid, direct: true, isWs: true }).action).toBe('pass');
    vi.stubEnv('COCKPIT_TOKEN', '');
    expect(check({ ...local, ...valid, direct: true }).action).toBe('deny');
  });

  it('blocks an IP on its fifth failure across HTTP and WebSocket and unblocks it ten minutes later', () => {
    const check = createAccessGate();
    expect(check(remote(invalid)).action).toBe('deny');
    expect(check(remote({ cookieHeader: 'cockpit_token=wrong' })).action).toBe('deny');
    expect(check(remote({ url: '/?token=wrong' })).action).toBe('deny');
    expect(check(remote({ ...invalid, isWs: true })).action).toBe('deny');
    expect(check(remote({ ...invalid, isWs: true }))).toEqual({ action: 'blocked', retryAfterSeconds: 600 });
    expect(check(remote({ ...valid, remoteAddr: '192.0.2.11' })).action).toBe('pass');
    expect(check(remote(valid))).toEqual({ action: 'blocked', retryAfterSeconds: 600 });

    vi.advanceTimersByTime(599_000);
    expect(check(remote(invalid))).toEqual({ action: 'blocked', retryAfterSeconds: 1 });
    vi.advanceTimersByTime(1_000);
    expect(check(remote(invalid)).action).toBe('deny');
    expect(check(remote(valid)).action).toBe('pass');
  });

  it('resets the streak on valid authentication and ignores requests without a token', () => {
    const check = createAccessGate();
    for (let i = 0; i < 4; i++) expect(check(remote(invalid)).action).toBe('deny');
    expect(check(remote(valid)).action).toBe('pass');
    for (let i = 0; i < 8; i++) expect(check(remote()).action).toBe('deny');
    for (let i = 0; i < 4; i++) expect(check(remote(invalid)).action).toBe('deny');
    expect(check(remote()).action).toBe('deny');
    expect(check(remote(invalid)).action).toBe('blocked');
  });

  it('keeps the HTTP query login, cookie login and WebSocket upgrade behavior', () => {
    const check = createAccessGate();
    expect(check(remote({ url: `/m?token=${token}&view=chat` }))).toMatchObject({
      action: 'redirect',
      location: '/m?view=chat',
      setCookie: expect.stringContaining('cockpit_token=test-token'),
    });
    expect(check(remote({ cookieHeader: 'cockpit_token=test-token' })).action).toBe('pass');
    expect(check(remote({ url: `/?token=${token}`, isWs: true })).action).toBe('pass');
  });

  it('allows a fresh sign-in after automatic retries with the previous cookie', () => {
    const audit = vi.fn<(event: AuthAuditEvent) => void>();
    const check = createAccessGate('', audit);
    const stale = { cookieHeader: 'cockpit_token=previous-token' };
    expect(check(remote(stale)).action).toBe('deny');
    for (let i = 0; i < 10; i++) expect(check(remote({ ...stale, isWs: true })).action).toBe('deny');
    expect(check(remote({ ...stale, url: `/m?token=${token}` }))).toMatchObject({
      action: 'redirect',
      location: '/m',
      setCookie: expect.stringContaining('cockpit_token=test-token'),
    });
    expect(audit.mock.calls.map(([event]) => event.result)).toEqual(['credential_rejected', 'login_succeeded']);
  });

  it('still enforces a block after distinct cookie failures', () => {
    const check = createAccessGate();
    for (let i = 0; i < 4; i++) {
      expect(check(remote({ cookieHeader: `cockpit_token=wrong-${i}` })).action).toBe('deny');
    }
    expect(check(remote({ cookieHeader: 'cockpit_token=wrong-4' }))).toEqual({
      action: 'blocked', retryAfterSeconds: 600,
    });
    expect(check(remote(valid)).action).toBe('blocked');
  });

  it('uses the socket IP for direct clients and ignores their claimed forwarded IP', () => {
    const check = createAccessGate('10.0.0.0/24');
    for (let i = 0; i < 5; i++) {
      check(via('192.0.2.10', `198.51.100.${i + 1}, 10.0.0.5`, invalid));
    }
    expect(check(remote(valid)).action).toBe('blocked');
    expect(check(remote({ ...valid, remoteAddr: '198.51.100.1' })).action).toBe('pass');
  });

  it('automatically uses the last address from a loopback proxy and normalizes IPv4-mapped addresses', () => {
    const check = createAccessGate();
    for (let i = 0; i < 5; i++) {
      check(via('127.0.0.1', `198.51.100.${i + 1}, ::ffff:192.0.2.10`, invalid));
    }
    expect(check(via('127.0.0.1', '192.0.2.10', valid)).action).toBe('blocked');
    expect(check(via('127.0.0.1', '198.51.100.1', valid)).action).toBe('pass');
    expect(check(remote({ remoteAddr: '127.0.0.1', ...invalid })).action).toBe('pass');
  });

  it('keeps authentication active when the loopback proxy supplies no valid last address', () => {
    const check = createAccessGate();
    const proxy = { remoteAddr: '127.0.0.1', forwarded: '192.0.2.10' };
    for (const forwardedFor of [undefined, '192.0.2.10, invalid']) {
      for (let i = 0; i < 6; i++) {
        expect(check(remote({ ...proxy, ...invalid, forwardedFor })).action).toBe('deny');
      }
    }
    expect(check(remote({ ...proxy, ...valid, forwardedFor: '192.0.2.10' })).action).toBe('pass');
  });

  it('walks through configured IPv4 and IPv6 proxies to a canonical visitor IP', () => {
    const check = createAccessGate('10.0.0.5, 2001:db8:100::/48');
    for (let i = 0; i < 5; i++) {
      check(via('::ffff:a00:5', `198.51.100.${i + 1}, 2001:0DB8:0000:0:0:0:0:42, 2001:db8:100::1`, invalid));
    }
    expect(check(via('127.0.0.1', '2001:db8::42, 10.0.0.5', valid)).action).toBe('blocked');
    expect(check(via('10.0.0.5', '2001:db8::43, 2001:db8:100::1', valid)).action).toBe('pass');
    expect(check(remote({ remoteAddr: '198.51.100.1', ...valid })).action).toBe('pass');
  });

  it('stops at an unconfigured intermediate hop and treats forwarded loopback as a client address', () => {
    const check = createAccessGate('10.0.0.0/24');
    for (let i = 0; i < 5; i++) {
      check(via('10.0.0.5', `198.51.100.${i + 1}, 10.0.1.9, 10.0.0.20`, invalid));
      check(via('10.0.0.5', `198.51.100.${i + 1}, 127.0.0.1`, invalid));
    }
    expect(check(via('10.0.0.5', '10.0.1.9', valid)).action).toBe('blocked');
    expect(check(via('10.0.0.5', '127.0.0.1', valid)).action).toBe('blocked');
    expect(check(via('10.0.0.5', '198.51.100.1', valid)).action).toBe('pass');
  });

  it('does not attribute malformed or proxy-only chains to a visitor', () => {
    const check = createAccessGate('10.0.0.0/24');
    for (let i = 0; i < 5; i++) {
      expect(check(via('10.0.0.5', '192.0.2.10, invalid, 10.0.0.20', invalid)).action).toBe('deny');
      expect(check(via('10.0.0.5', '10.0.0.20', invalid)).action).toBe('deny');
    }
    expect(check(via('10.0.0.5', '192.0.2.10', valid)).action).toBe('pass');
  });

  it.each(['proxy.example', '10.0.0.0/', '10.0.0.0/33', '2001:db8::/129', '10.0.0.0/24/1'])(
    'rejects an invalid trusted proxy entry %s',
    (entry) => expect(() => createAccessGate(`10.0.0.5,${entry}`)).toThrow('Invalid COCKPIT_TRUSTED_PROXIES'),
  );

  it('handles malformed cookies and still accepts a valid bearer token', () => {
    const check = createAccessGate();
    expect(check(remote({ cookieHeader: 'cockpit_token=%' })).action).toBe('deny');
    expect(check(remote({ cookieHeader: 'other=%', ...valid })).action).toBe('pass');
  });

  it('audits rejected tokens and the start of one lockout across HTTP and WebSocket', () => {
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    const audit = vi.fn<(event: AuthAuditEvent) => void>();
    const check = createAccessGate('', audit);
    check(remote());
    check(remote({ remoteAddr: '127.0.0.1', ...invalid }));
    vi.stubEnv('COCKPIT_TOKEN', '');
    check(remote(invalid));
    vi.stubEnv('COCKPIT_TOKEN', token);
    expect(audit).not.toHaveBeenCalled();

    for (let i = 0; i < 4; i++) check(via('127.0.0.1', '198.51.100.17, ::ffff:192.0.2.10', invalid));
    check(remote({ url: '/?token=wrong&path=private', isWs: true }));
    check(remote(valid));
    check(remote(invalid));

    expect(audit.mock.calls.flat()).toEqual(
      ['credential_rejected', 'credential_rejected', 'credential_rejected', 'credential_rejected', 'ip_blocked']
        .map((result) => ({ time: '2026-11-30T12:00:00.000Z', ip: '192.0.2.10', result })),
    );
  });

  it('records cookie issuance and groups other successful requests for 15 minutes per verified IP', () => {
    const audit = vi.fn<(event: AuthAuditEvent) => void>();
    const check = createAccessGate('', audit);
    const login = remote({ url: `/?token=${token}&path=private` });
    const cookie = remote({ cookieHeader: `cockpit_token=${token}` });
    check(login);
    check(cookie);
    check(remote({ ...valid, isWs: true }));
    check({ ...cookie, remoteAddr: '192.0.2.11' });
    vi.advanceTimersByTime(15 * 60 * 1_000);
    check(cookie);
    check(login);

    expect(audit.mock.calls.map(([{ ip, result }]) => [ip, result])).toEqual([
      ['192.0.2.10', 'login_succeeded'],
      ['192.0.2.11', 'authenticated'],
      ['192.0.2.10', 'authenticated'],
      ['192.0.2.10', 'login_succeeded'],
    ]);
  });

  it('audits credentials with a null IP when a proxy provides no verified visitor address', () => {
    const audit = vi.fn<(event: AuthAuditEvent) => void>();
    const check = createAccessGate('10.0.0.0/24', audit);
    check(via('10.0.0.5', '198.51.100.3, invalid, 10.0.0.4', invalid));
    check(via('10.0.0.5', '10.0.0.4', valid));
    expect(audit.mock.calls.map(([{ ip, result }]) => [ip, result])).toEqual([
      [null, 'credential_rejected'],
      [null, 'authenticated'],
    ]);
  });
});
