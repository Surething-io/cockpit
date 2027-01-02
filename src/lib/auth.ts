/**
 * auth.ts — shared access policy for every HTTP request and WebSocket upgrade.
 *
 * Consumed by server.mjs (plain boot): the request / upgrade / share gate. Kept
 * stdlib-only and NOT Effect-wrapped so it imports cleanly into
 * the plain server boot. (Outside the EFFECT.md enforced globs — src/app/api/**
 * + src/lib/effect/** — so plain code is fine here.)
 *
 * The main listener preserves token-optional deployments. A dedicated
 * network listener always requires a token. Loopback peers qualify as local
 * only on the main listener and without proxy forwarding metadata.
 */
import { createHash, timingSafeEqual } from 'crypto';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP, SocketAddress } from 'node:net';
import { hostname as osHostname } from 'os';
import { activeAccessToken } from '../../packages/shared/utils/src/remoteAccess.mjs';
import { SESSION_ACCESS_PREFIX, matchSessionAccess } from '../../packages/shared/utils/src/sessionAccess.mjs';
import { remoteEndpoints } from '../../bin/cli/registry.mjs';

export const COOKIE_NAME = 'cockpit_token';
const QUERY_KEY = 'token';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year
const MAX_TOKEN_FAILURES = 5;
const BLOCK_DURATION_SECONDS = 10 * 60;
const MAX_TRACKED_ADDRESSES = 16_384;
const AUDIT_SUCCESS_INTERVAL_MS = 15 * 60 * 1_000;

export function tokenEnabled(): boolean {
  return Boolean(activeAccessToken());
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function isLoopbackAddr(addr: string | undefined): boolean {
  if (!addr) return false;
  // The whole 127.0.0.0/8 block, in both the IPv4 form and the IPv4-mapped IPv6 form a
  // dual-stack (`::`) listener reports. Matching only ::ffff:127.0.0.1 let a page
  // DNS-rebound to 127.0.0.2 skip the Host check (constraints/origin-gate-properties).
  return addr === '::1' || addr.startsWith('127.') || addr.toLowerCase().startsWith('::ffff:127.');
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = '';
    }
  }
  return out;
}

function tokenFromQuery(url: string): string | undefined {
  try {
    return new URL(url, 'http://localhost').searchParams.get(QUERY_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

// Same URL minus the ?token= param (so the secret doesn't linger in the address
// bar / history after the cookie is set).
function stripTokenParam(url: string): string {
  try {
    const u = new URL(url, 'http://localhost');
    u.searchParams.delete(QUERY_KEY);
    const qs = u.searchParams.toString();
    return u.pathname + (qs ? `?${qs}` : '') + (u.hash || '');
  } catch {
    return '/';
  }
}

export function makeCookie(token: string, secure: boolean): string {
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${COOKIE_MAX_AGE}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export interface AccessInput {
  url: string;
  remoteAddr: string | undefined;
  cookieHeader: string | undefined;
  authHeader: string | undefined;
  /** Presence of any forwarding header → relayed by a proxy/tunnel. */
  forwarded: string | undefined;
  /** X-Forwarded-For as received from the TCP peer. */
  forwardedFor?: string;
  isWs: boolean;
  isHttps: boolean;
  /** A connection accepted by the dedicated network address. */
  direct?: boolean;
}

export type AccessDecision =
  | { action: 'pass' }
  | { action: 'redirect'; location: string; setCookie: string }
  | { action: 'blocked'; retryAfterSeconds: number }
  | { action: 'deny' };

export interface AuthAuditEvent {
  time: string;
  ip: string | null;
  result: 'login_succeeded' | 'authenticated' | 'credential_rejected' | 'ip_blocked';
}

function parseTrustedProxies(config: string): BlockList {
  const proxies = new BlockList();
  for (const entry of config.split(',').map((value) => value.trim()).filter(Boolean)) {
    const [address, prefix, extra] = entry.split('/');
    const version = isIP(address);
    const family = version === 6 ? 'ipv6' : 'ipv4';
    const maxPrefix = version === 6 ? 128 : 32;
    if (!version || address.includes('%') || extra !== undefined ||
        (prefix !== undefined && (!/^\d{1,3}$/.test(prefix) || Number(prefix) > maxPrefix))) {
      throw new Error(`Invalid COCKPIT_TRUSTED_PROXIES entry "${entry}"; expected an IP address or CIDR range`);
    }
    if (prefix === undefined) proxies.addAddress(address, family);
    else proxies.addSubnet(address, Number(prefix), family);
  }
  return proxies;
}

function normalizeAddress(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const version = isIP(address);
  if (version === 4) return address;
  if (version === 6) {
    return new SocketAddress({ address, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '');
  }
  return undefined;
}

interface RequestIdentity {
  readonly direct: boolean;
  readonly loopback: boolean;
  readonly forwarded: boolean;
  readonly local: boolean;
}

function requestIdentity(input: Pick<AccessInput, 'remoteAddr' | 'forwarded' | 'direct'>): RequestIdentity {
  const direct = input.direct === true;
  const loopback = isLoopbackAddr(input.remoteAddr);
  const forwarded = Boolean(input.forwarded);
  return { direct, loopback, forwarded, local: !direct && loopback && !forwarded };
}

function proxyTrust(config: string) {
  const proxies = parseTrustedProxies(config);
  return (address: string) => proxies.check(address, address.includes(':') ? 'ipv6' : 'ipv4');
}

function clientAddress(
  input: Pick<AccessInput, 'remoteAddr' | 'forwardedFor'>,
  identity: RequestIdentity,
  isTrusted: ReturnType<typeof proxyTrust>,
) {
  const peer = normalizeAddress(input.remoteAddr);
  if (!peer || identity.direct || (!identity.loopback && !isTrusted(peer))) return peer;

  // An invalid entry ends the verified chain. Loopback is implicitly trusted
  // only as the TCP peer, not as an intermediate hop in X-Forwarded-For.
  const chain = input.forwardedFor?.split(',') ?? [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const address = normalizeAddress(chain[i].trim());
    if (!address || !isTrusted(address)) return address;
  }
  return undefined;
}

type Attempt = { failures: number; lastCookieFailure?: string; blockedUntil?: number };
type AuditResult = AuthAuditEvent['result'];
type AccessTransition = {
  decision: AccessDecision;
  attempt?: Attempt;
  audit?: AuditResult;
};

function evaluateAccess(input: AccessInput, token: string, now: number, previous: Attempt | undefined): AccessTransition {
  if (previous?.blockedUntil !== undefined && previous.blockedUntil > now) {
    return {
      decision: { action: 'blocked', retryAfterSeconds: Math.ceil((previous.blockedUntil - now) / 1_000) },
      attempt: previous,
    };
  }
  const attempt = previous?.blockedUntil === undefined ? previous : undefined;
  const cookie = parseCookies(input.cookieHeader)[COOKIE_NAME];
  const bearer = input.authHeader?.startsWith('Bearer ') ? input.authHeader.slice(7).trim() : undefined;
  const headerMatches = (cookie && safeEqual(cookie, token)) || (bearer && safeEqual(bearer, token));
  const query = tokenFromQuery(input.url);
  if (headerMatches || (query && safeEqual(query, token))) {
    if (headerMatches || input.isWs) return { decision: { action: 'pass' }, audit: 'authenticated' };
    return {
      decision: { action: 'redirect', location: stripTokenParam(input.url), setCookie: makeCookie(token, input.isHttps) },
      audit: 'login_succeeded',
    };
  }
  // An anonymous visit is normal on the first load. It does not change a streak.
  if (cookie === undefined && bearer === undefined && query === undefined) return { decision: { action: 'deny' }, attempt };
  // A browser can carry the same stale cookie on every reload or reconnect
  // after a token rotation. Count the cookie once until the credential changes.
  const cookieFailure = cookie !== undefined && bearer === undefined && query === undefined
    ? createHash('sha256').update(cookie).digest('hex')
    : undefined;
  if (cookieFailure !== undefined && cookieFailure === attempt?.lastCookieFailure) {
    return { decision: { action: 'deny' }, attempt };
  }
  const failures = (attempt?.failures ?? 0) + 1;
  if (failures >= MAX_TOKEN_FAILURES) {
    return {
      decision: { action: 'blocked', retryAfterSeconds: BLOCK_DURATION_SECONDS },
      attempt: { failures, blockedUntil: now + BLOCK_DURATION_SECONDS * 1_000 },
      audit: 'ip_blocked',
    };
  }
  return { decision: { action: 'deny' }, attempt: { failures, lastCookieFailure: cookieFailure }, audit: 'credential_rejected' };
}

function remember<K, V>(history: Map<K, V>, key: K, value: V) {
  history.delete(key);
  if (history.size >= MAX_TRACKED_ADDRESSES) {
    const oldest = history.keys().next();
    if (!oldest.done) history.delete(oldest.value);
  }
  history.set(key, value);
}

function accessPolicy(isTrusted: ReturnType<typeof proxyTrust>, audit?: (event: AuthAuditEvent) => void) {
  const attempts = new Map<string, Attempt>();
  const recentSuccesses = new Map<string | null, number>();
  return (input: AccessInput, identity: RequestIdentity, token: string): AccessDecision => {
    if (!token) return { action: identity.direct ? 'deny' : 'pass' };
    if (identity.local) return { action: 'pass' };

    const address = clientAddress(input, identity, isTrusted);
    const ip = address ?? null;
    const previous = address ? attempts.get(address) : undefined;
    const now = Date.now();
    const transition = evaluateAccess(input, token, now, previous);
    if (address && transition.attempt !== previous) {
      if (transition.attempt) remember(attempts, address, transition.attempt);
      else attempts.delete(address);
    }
    if (audit && transition.audit) {
      const result = transition.audit;
      if (result === 'authenticated' || result === 'login_succeeded') {
        if (result === 'login_succeeded' || now - (recentSuccesses.get(ip) ?? -Infinity) >= AUDIT_SUCCESS_INTERVAL_MS) {
          audit({ time: new Date(now).toISOString(), ip, result });
          remember(recentSuccesses, ip, now);
        }
      } else if (address || result === 'credential_rejected') {
        audit({ time: new Date(now).toISOString(), ip, result });
      }
    }
    return transition.decision;
  };
}

export function createAccessGate(trustedProxyConfig = '', audit?: (event: AuthAuditEvent) => void) {
  const check = accessPolicy(proxyTrust(trustedProxyConfig), audit);
  return (input: AccessInput): AccessDecision => check(input, requestIdentity(input), activeAccessToken());
}

// ============================================================================
// Origin / Host gate — independent of token mode, always on.
//
// Three browser-borne attacks reach a local-only server even with no token:
//
//   1. DNS rebinding: an attacker page on evil.example re-resolves its own name
//      to 127.0.0.1. The browser then treats our responses as same-origin to the
//      attacker and lets it READ them (session transcripts, search results).
//      The only tell is the Host header, which still says evil.example.
//   2. Cross-site request forgery: any website can fire a "simple" POST
//      (text/plain body, no preflight) at http://127.0.0.1:<port>/api/... and
//      `parseJsonRaw` happily parses it — e.g. dispatching a bypassPermissions
//      agent run in an arbitrary cwd. Browsers always attach `Origin` to such
//      requests; curl, the cockpit CLI and skills never do.
//   3. Cross-site GET: any website can load our GET endpoints as an image or a
//      script, or frame a page of ours to trick a click out of the user. Such a
//      request carries no Origin. The browser does say who made it, in
//      Sec-Fetch-Site (https and localhost only), which a page cannot forge.
//
// Rules (KISS):
//   - A dedicated listener accepts only the Host matching the bound IP.
//   - On the main listener, a LOOPBACK peer must address us by a loopback name, this machine's
//     hostname, or COCKPIT_ALLOWED_HOSTS. A forwarding header does NOT exempt
//     it: the header is client-controlled, and a DNS-rebound page can add it to
//     a same-origin request. It only defers to the token gate when token mode
//     is on (checkAccess then makes every forwarded request authenticate, and a
//     rebound page holds no cookie/bearer for this host).
//     Non-loopback peers (LAN with COCKPIT_HOST=0.0.0.0) are not checked here.
//   - A state-changing request (non GET/HEAD/OPTIONS) or a WebSocket upgrade
//     that carries an Origin must be same-origin with Host. No Origin → pass.
//   - Whatever the method, a request from another site (Sec-Fetch-Site:
//     cross-site) passes only if it opens a page in a tab: a link to us. Other
//     ports of this computer are `same-site` and pass. So a new GET endpoint
//     needs no check of its own; without the header (curl, plain http) → pass.
// ============================================================================

export interface OriginGateInput {
  method: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  remoteAddr: string | undefined;
  /** Presence of any forwarding header → relayed by a proxy/tunnel. */
  forwarded: string | undefined;
  directHost?: string;
  isWs: boolean;
  /** Sec-Fetch-Site, -Mode and -Dest. */
  fetchSite?: string;
  fetchMode?: string;
  fetchDest?: string;
}

export type OriginGateDecision = { action: 'pass' } | { action: 'deny'; reason: string };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Hostname part of a Host header value: strips the port, keeps IPv6 brackets off. */
export function hostnameOfHostHeader(host: string | undefined): string | null {
  if (!host) return null;
  const h = host.trim().toLowerCase();
  if (!h) return null;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(1, end) : null;
  }
  const colon = h.lastIndexOf(':');
  return colon >= 0 ? h.slice(0, colon) : h;
}

export function isLoopbackHostname(name: string): boolean {
  return (
    name === 'localhost' ||
    name.endsWith('.localhost') ||
    name === '::1' ||
    /^127(\.\d{1,3}){3}$/.test(name)
  );
}

function allowedExtraHostnames(): Set<string> {
  const out = new Set<string>();
  const add = (v: string | undefined) => {
    const n = v?.trim().toLowerCase();
    if (n) out.add(n);
  };
  try {
    const hn = osHostname();
    add(hn);
    if (hn && !hn.includes('.')) add(`${hn}.local`);
  } catch {
    // os.hostname() never throws in practice; stay open to it.
  }
  const bind = process.env.COCKPIT_HOST;
  if (bind && bind !== '0.0.0.0' && bind !== '::') add(bind);
  for (const part of (process.env.COCKPIT_ALLOWED_HOSTS || '').split(',')) add(part);
  return out;
}

export function checkOriginGate(
  input: OriginGateInput,
  {
    identity = requestIdentity({ ...input, direct: input.directHost !== undefined }),
    requireToken = tokenEnabled(), allowedHosts = allowedExtraHostnames(),
  } = {},
): OriginGateDecision {
  if (identity.direct) {
    const host = normalizeAddress(hostnameOfHostHeader(input.host) ?? undefined);
    if (!host || host !== normalizeAddress(input.directHost)) return { action: 'deny', reason: 'host not allowed' };
  } else if (identity.loopback) {
    const name = hostnameOfHostHeader(input.host);
    const hostAllowed = !!name && (isLoopbackHostname(name) || allowedHosts.has(name));
    const deferToTokenGate = identity.forwarded && requireToken;
    if (!hostAllowed && !deferToTokenGate) {
      return { action: 'deny', reason: 'host not allowed' };
    }
  }

  if (input.fetchSite === 'cross-site' && !(input.fetchMode === 'navigate' && input.fetchDest === 'document')) {
    return { action: 'deny', reason: 'cross-site' };
  }

  const mutating = input.isWs || !SAFE_METHODS.has((input.method || 'GET').toUpperCase());
  if (mutating && input.origin !== undefined) {
    if (!input.host) return { action: 'deny', reason: 'missing host' };
    let originHost: string;
    let defaultPort: string;
    try {
      const o = new URL(input.origin);
      originHost = o.host;
      defaultPort = o.protocol === 'https:' ? ':443' : o.protocol === 'http:' ? ':80' : '';
    } catch {
      return { action: 'deny', reason: 'unparseable origin' };
    }
    // URL drops the scheme's default port from the origin; drop it from Host too, so
    // `Host: localhost:443` matches `Origin: https://localhost:443`.
    let selfHost = input.host.trim().toLowerCase();
    if (defaultPort && selfHost.endsWith(defaultPort)) selfHost = selfHost.slice(0, -defaultPort.length);
    if (!originHost || originHost.toLowerCase() !== selfHost) {
      return { action: 'deny', reason: 'cross-origin' };
    }
  }

  return { action: 'pass' };
}

// ============================================================================
// Session access (PDR-0016): the credential of one chat session on another
// computer. It opens the endpoints behind `cockpit --on` and nothing else, is
// checked before the token gate, and is never treated as local: presenting it
// through a tunnel that ends at loopback must not widen it.
// ============================================================================

/** Its own path segments only: no `%`, no `..`, nothing the app could read as another route. */
const SESSION_ENDPOINTS = [
  { method: 'GET', pattern: /^\/api\/(?:health|version)$/ },
  ...remoteEndpoints().map(({ method, path }) => ({
    method,
    pattern: new RegExp(`^${path.replace(/\[[^\]]+\]/g, '[A-Za-z0-9_-]+')}$`),
  })),
];

function sessionAccess(input: { method?: string; url: string; authHeader?: string; isWs: boolean }) {
  const credential = input.authHeader?.startsWith('Bearer ') ? input.authHeader.slice(7).trim() : '';
  if (!credential.startsWith(SESSION_ACCESS_PREFIX)) return null;
  const entry = matchSessionAccess(credential);
  // Not a guess at the access token (256 random bits): counting it would lock out the
  // user's own browser on that computer once access was taken back.
  if (!entry) return { action: 'deny' as const };
  const path = input.url.split('?')[0];
  if (input.isWs || !SESSION_ENDPOINTS.some((e) => e.method === input.method && e.pattern.test(path))) {
    return { action: 'forbidden' as const, reason: 'a session of another computer can use overview and session commands only' };
  }
  return { action: 'pass' as const, local: false, authenticatedUpdate: false, remotePeer: undefined, sessionOf: entry.label };
}

const FORWARDING_HEADERS = [
  'x-forwarded-for', 'x-real-ip', 'forwarded', 'x-forwarded-proto', 'x-forwarded-host', 'x-forwarded-port',
];

/** Adapt Node's two request entry points to the same access-policy inputs. */
function adaptRequest(req: IncomingMessage, direct: boolean, isWs: boolean) {
  const headers = req.headers;
  const header = (name: string) => {
    const value = headers[name];
    return Array.isArray(value) ? value.join(',') : value;
  };
  const forwarded = FORWARDING_HEADERS.some((name) => headers[name] !== undefined);
  return {
    method: req.method, url: req.url || '', host: headers.host, origin: headers.origin,
    remoteAddr: req.socket.remoteAddress, directHost: direct ? req.socket.localAddress : undefined,
    authHeader: headers.authorization, cookieHeader: headers.cookie, isWs, direct,
    forwarded: forwarded ? 'forwarded' : undefined,
    fetchSite: header('sec-fetch-site'), fetchMode: header('sec-fetch-mode'), fetchDest: header('sec-fetch-dest'),
    forwardedFor: header('x-forwarded-for'),
    forwardedHttps: header('x-forwarded-proto')?.split(',')[0].trim() === 'https',
  };
}

export function createRequestGate(trustedProxyConfig = '', audit?: (event: AuthAuditEvent) => void) {
  const isTrusted = proxyTrust(trustedProxyConfig);
  const check = accessPolicy(isTrusted, audit);
  const allowedHosts = allowedExtraHostnames();
  return (req: IncomingMessage, direct: boolean, isWs: boolean, tailnetProxy = false) => {
    const input = adaptRequest(req, direct, isWs);
    const identity = requestIdentity(input);
    const token = activeAccessToken();
    // Serve is a dedicated loopback HTTPS proxy. Treat every request as remote
    // and fail closed even if the token is missing or Funnel is enabled externally.
    if (tailnetProxy && (!token || !identity.loopback || !input.forwardedHttps || req.headers['tailscale-funnel-request'] !== undefined)) {
      return { action: 'forbidden' as const, reason: 'requires private Tailscale HTTPS and an active token' };
    }
    const origin = checkOriginGate(input, { identity, requireToken: Boolean(token), allowedHosts });
    if (origin.action === 'deny') return { action: 'forbidden' as const, reason: origin.reason };

    const session = sessionAccess(input);
    if (session) return session;

    const peer = normalizeAddress(input.remoteAddr);
    const trustedProxy = !identity.direct && !!peer && (identity.loopback || isTrusted(peer));
    const isHttps = trustedProxy && input.forwardedHttps;
    const access = check({ ...input, isHttps }, identity, token);
    if (access.action !== 'pass') return access;

    return {
      action: 'pass' as const,
      local: identity.local,
      // Reaching this point with a token set means the request presented it.
      authenticatedUpdate: !identity.local && Boolean(token),
      remotePeer: isWs && !identity.local ? {
        address: clientAddress(input, identity, isTrusted) ?? null,
        transport: identity.direct ? 'direct' as const : trustedProxy && identity.forwarded ? 'proxy' as const : 'network' as const,
      } : undefined,
    };
  };
}
