/**
 * Reverse proxy from an opened tailnet port to a web service on this machine.
 *
 * Runs behind the shared request gate (server.mjs), so every request it sees is signed in.
 * Cookies ignore ports: the browser sends Cockpit's login cookie to every port of the host.
 * So a port is no boundary between pages, and these rules make up for it:
 *   - Cockpit's credential never reaches the service, nor its page (address bar included);
 *   - the service cannot replace or clear Cockpit's login;
 *   - a page that restricts who may frame it lets in Cockpit's own origin, and nothing more.
 * The service sees an ordinary local request (Host and Origin on the address its link names),
 * which is what dev servers that check the Host accept.
 */
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { loopbackAddresses, parseLocalServiceUrl, serviceAddress, type LocalService } from '@cockpit/shared-utils/localService';
import { activeAccessToken } from '@cockpit/shared-utils/remoteAccess';

const COCKPIT_COOKIE = 'cockpit_token';
const QUERY_KEY = 'token';
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'upgrade'];

export interface LocalPortProxy {
  readonly request: (req: IncomingMessage, res: ServerResponse) => void;
  readonly upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
}

/** The request path without Cockpit's token, or null when it does not carry it. */
export function pathWithoutToken(path: string, token: string): string | null {
  const mark = path.indexOf('?');
  if (mark < 0 || !token) return null;
  const pairs = path.slice(mark + 1).split('&');
  // A `token` of the service's own has another value and stays, byte for byte.
  const kept = pairs.filter((pair) => {
    const values = new URLSearchParams(pair).getAll(QUERY_KEY);
    return !values.includes(token);
  });
  if (kept.length === pairs.length) return null;
  return path.slice(0, mark) + (kept.length ? `?${kept.join('&')}` : '');
}

function requestHeaders(req: IncomingMessage, local: string, token: string): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = {};
  const listed = String(req.headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim());
  for (const [name, value] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.includes(name) || listed.includes(name)) continue;
    if (name === 'forwarded' || /^(?:x-forwarded-|x-real-ip$|tailscale-|x-cockpit-)/.test(name)) continue;
    headers[name] = value;
  }
  const cookie = req.headers.cookie?.split(';').map((part) => part.trim())
    .filter((part) => part && part.split('=', 1)[0].trim() !== COCKPIT_COOKIE).join('; ');
  if (cookie) headers.cookie = cookie; else delete headers.cookie;
  if (token && headers.authorization?.slice(7).trim() === token) delete headers.authorization;

  const here = `https://${req.headers.host}`;
  headers.host = local;
  if (headers.origin === here) headers.origin = `http://${local}`;
  if (headers.referer === here || headers.referer?.startsWith(here + '/')) {
    const path = headers.referer.slice(here.length);
    headers.referer = `http://${local}${pathWithoutToken(path, token) ?? path}`;
  }
  return headers;
}

/**
 * Add Cockpit to whoever the page allows to frame it. A page without a restriction stays without;
 * `frame-ancestors` replaces X-Frame-Options, which cannot name an origin.
 */
function allowFramingBy(cockpit: ReadonlySet<string>, headers: IncomingHttpHeaders): void {
  const own = String(headers['x-frame-options'] ?? '').toLowerCase().split(',').map((value) => value.trim());
  delete headers['x-frame-options'];
  let named = false;
  // Several policies arrive joined by commas, and a page must satisfy each of them.
  const policies = String(headers['content-security-policy'] ?? '').split(',').map((policy) => policy.split(';').map((directive) => {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name.toLowerCase() !== 'frame-ancestors') return directive;
    named = true;
    return ` ${['frame-ancestors', ...sources.filter((source) => source.toLowerCase() !== "'none'"), ...cockpit].join(' ')}`;
  }).join(';').trim()).filter(Boolean);
  // Browsers ignore X-Frame-Options next to frame-ancestors, and values other than these two.
  if (!named && own.includes('deny')) policies.push(['frame-ancestors', ...cockpit].join(' '));
  else if (!named && own.includes('sameorigin')) policies.push(["frame-ancestors 'self'", ...cockpit].join(' '));
  if (policies.length) headers['content-security-policy'] = policies.join(', ');
}

function responseHeaders(upstream: IncomingMessage, { address, port }: { address: string; port: number }, cockpit: ReadonlySet<string>): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = { ...upstream.headers };
  for (const name of [...HOP_BY_HOP, 'transfer-encoding', 'clear-site-data']) delete headers[name];
  allowFramingBy(cockpit, headers);
  const cookies = upstream.headers['set-cookie']
    ?.filter((cookie) => cookie.split(/[=;]/, 1)[0].trim() !== COCKPIT_COOKIE);
  if (cookies?.length) headers['set-cookie'] = cookies; else delete headers['set-cookie'];
  // A redirect to the service's own absolute address would send the visitor to their device.
  // `//host/x` leaves the scheme to the page's, which is http for the service and https out here.
  const to = headers.location ? parseLocalServiceUrl(headers.location.trim().replace(/^[/\\]{2}/, 'http://')) : null;
  if (to && to.port === port && loopbackAddresses(to.host).includes(address)) {
    // `/.//x`: a bare `//x` would name a host.
    headers.location = /^[/\\]{2}/.test(to.path) ? `/.${to.path}` : to.path;
  }
  return headers;
}

/** Status line and headers of a response relayed on a raw upgrade socket. */
function rawHead(upstream: IncomingMessage, headers: IncomingHttpHeaders): string {
  const lines = Object.entries(headers).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((item) => `${name}: ${item}`));
  return `HTTP/1.1 ${upstream.statusCode} ${upstream.statusMessage}\r\n${lines.join('\r\n')}\r\n\r\n`;
}

/**
 * `address` is the one IP the port was confirmed on. Resolving `localhost` again per request could
 * reach another program, listening on the same port of the other address family.
 */
export function createLocalPortProxy({ service, address, cockpit }: {
  readonly service: LocalService;
  readonly address: string;
  /** Origins Cockpit itself is opened at. */
  readonly cockpit: ReadonlySet<string>;
}): LocalPortProxy {
  const { port } = service;
  const local = serviceAddress(service);
  const target = { host: address, port, agent: false } as const;
  return {
    request(req, res) {
      const token = activeAccessToken();
      const path = req.url ?? '/';
      const clean = pathWithoutToken(path, token);
      if (clean !== null && (req.method === 'GET' || req.method === 'HEAD')) {
        // Out of the address bar before the page's own scripts can read it. `/.//x` as above.
        res.writeHead(302, { Location: clean.startsWith('//') ? `/.${clean}` : clean, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const upstream = httpRequest({
        ...target, method: req.method, path: clean ?? path, headers: requestHeaders(req, local, token),
      });
      upstream.on('response', (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.statusMessage, responseHeaders(reply, { address, port }, cockpit));
        // An event stream may stay silent after its headers.
        res.flushHeaders();
        reply.on('error', () => res.destroy());
        reply.pipe(res);
      });
      upstream.on('error', () => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`502 Bad Gateway - nothing answers on ${local} of the computer running Cockpit\n`);
      });
      res.on('close', () => upstream.destroy());
      req.on('error', () => upstream.destroy());
      req.pipe(upstream);
    },

    upgrade(req, socket, head) {
      const token = activeAccessToken();
      const path = req.url ?? '/';
      const upstream = httpRequest({
        ...target, method: req.method, path: pathWithoutToken(path, token) ?? path,
        headers: { ...requestHeaders(req, local, token), connection: 'Upgrade', upgrade: req.headers.upgrade },
      });
      upstream.on('upgrade', (reply, remote, serviceHead) => {
        socket.write(rawHead(reply, { ...responseHeaders(reply, { address, port }, cockpit), connection: 'Upgrade', upgrade: reply.headers.upgrade }));
        if (serviceHead.length) socket.write(serviceHead);
        if (head.length) remote.write(head);
        remote.on('error', () => socket.destroy());
        remote.on('close', () => socket.destroy());
        socket.on('close', () => remote.destroy());
        remote.pipe(socket).pipe(remote);
      });
      upstream.on('response', (reply) => {
        // The service refused to upgrade: its answer ends the connection.
        socket.write(rawHead(reply, { ...responseHeaders(reply, { address, port }, cockpit), connection: 'close' }));
        reply.on('error', () => socket.destroy());
        reply.pipe(socket);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.end();
    },
  };
}
