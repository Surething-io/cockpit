import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalPortProxy, pathWithoutToken } from './localPortProxy';

const TOKEN = 'a'.repeat(64);
const HOST = 'machine.example.ts.net:5173';
const COCKPIT = 'https://machine.example.ts.net';
let servers: Server[] = [];

const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

async function proxied(service: Server | number, host = 'localhost', address = '127.0.0.1') {
  const target = typeof service === 'number' ? service : await listen(service);
  const proxy = createLocalPortProxy({
    service: { host, port: target }, address, cockpit: new Set([COCKPIT]),
  });
  const server = createServer(proxy.request);
  server.on('upgrade', proxy.upgrade);
  return { target, port: await listen(server) };
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
const send = (port: number, path: string, headers: Record<string, string> = {}, method = 'GET', body?: string) =>
  new Promise<Reply>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: HOST, ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });

const echo = (req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body })));
};

beforeEach(() => vi.stubEnv('COCKPIT_TOKEN', TOKEN));
afterEach(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  servers = [];
  vi.unstubAllEnvs();
});

describe('local port proxy', () => {
  it('makes a remote request look local and keeps the credential out of every part of it', async () => {
    const { port, target } = await proxied(createServer(echo));
    const reply = await send(port, `/api?token=${TOKEN}&x=1`, {
      cookie: `theme=dark; cockpit_token=${TOKEN}; sid=1`,
      authorization: `Bearer ${TOKEN}`,
      origin: `https://${HOST}`,
      referer: `https://${HOST}/page?token=${TOKEN}`,
      'x-forwarded-for': '100.64.0.2', 'x-forwarded-proto': 'https', 'tailscale-user-login': 'someone',
    }, 'POST', 'payload');
    expect(reply.body).not.toContain(TOKEN);
    const seen = JSON.parse(reply.body);
    expect(seen).toMatchObject({
      method: 'POST', url: '/api?x=1', body: 'payload',
      headers: {
        host: `localhost:${target}`, origin: `http://localhost:${target}`,
        referer: `http://localhost:${target}/page`, cookie: 'theme=dark; sid=1',
      },
    });
    expect(Object.keys(seen.headers).filter((name) => /forwarded|tailscale|authorization/.test(name))).toEqual([]);
  });

  it('keeps what belongs to the service: another origin, its own bearer and token', async () => {
    const { port } = await proxied(createServer(echo));
    const seen = JSON.parse((await send(port, '/a?token=own&q=%20+', {
      origin: 'https://other.example', authorization: 'Bearer own',
    })).body);
    expect(seen).toMatchObject({ url: '/a?token=own&q=%20+', headers: { origin: 'https://other.example', authorization: 'Bearer own' } });
  });

  it('takes the token out of the address bar before the page loads', async () => {
    const service = vi.fn(echo);
    const { port } = await proxied(createServer(service));
    const reply = await send(port, `/a/b.html?x=1&token=${TOKEN}`);
    expect([reply.status, reply.headers.location]).toEqual([302, '/a/b.html?x=1']);
    const doubled = await send(port, `//evil.example/?token=${TOKEN}`);
    expect(new URL(doubled.headers.location!, `https://${HOST}`).host).toBe(HOST);
    expect(service).not.toHaveBeenCalled();
    expect(pathWithoutToken('/a?%74oken=' + TOKEN, TOKEN)).toBe('/a');
    expect(pathWithoutToken('/a?token=own', TOKEN)).toBeNull();
  });

  it('does not let the service touch the login or redirect to the visitor\'s own device', async () => {
    let location = '';
    const { port, target } = await proxied(createServer((_req, res) => {
      res.writeHead(302, {
        Location: location, 'Clear-Site-Data': '"cookies"',
        'Set-Cookie': ['cockpit_token=; Max-Age=0', 'sid=2; Path=/'],
      });
      res.end();
    }));
    location = `http://localhost:${target}/next?a=1`;
    const reply = await send(port, '/');
    expect(reply.headers).toMatchObject({ location: '/next?a=1', 'set-cookie': ['sid=2; Path=/'] });
    expect(reply.headers['clear-site-data']).toBeUndefined();
    location = `http://localhost:${target}//evil.example/`;
    expect(new URL((await send(port, '/')).headers.location!, `https://${HOST}`).host).toBe(HOST);
    location = 'https://login.example/';
    expect((await send(port, '/')).headers.location).toBe(location);
  });

  it('takes a redirect for the service\'s own only when it names the address the port was opened on', async () => {
    const own: Array<[string, string, string[], string[]]> = [
      ['localhost', '127.0.0.1', ['localhost', '127.0.0.1', '0.0.0.0'], ['[::1]', '127.0.0.2']],
      ['127.0.0.2', '127.0.0.2', ['127.0.0.2'], ['127.0.0.1', '[::1]']],
      ['[::1]', '::1', ['[::1]', 'localhost'], ['127.0.0.1']],
    ];
    for (const [host, address, same, others] of own) {
      let location = '';
      const service = createServer((_req, res) => { res.writeHead(302, { Location: location }); res.end(); });
      const bound = await new Promise<boolean>((resolve) => {
        service.once('error', () => resolve(false));
        service.listen(0, address, () => resolve(true));
      });
      // Not every system has this address (macOS lacks 127.0.0.2).
      if (!bound) continue;
      servers.push(service);
      const target = (service.address() as AddressInfo).port;
      const { port } = await proxied(target, host, address);
      for (const name of same) {
        for (const scheme of ['http:', '']) {
          location = `${scheme}//${name}:${target}/next?a=%2f`;
          expect((await send(port, '/')).headers.location, `${host} -> ${location}`).toBe('/next?a=%2f');
        }
      }
      for (const elsewhere of ['//login.example/next', '/next', 'next']) {
        location = elsewhere;
        expect((await send(port, '/')).headers.location).toBe(elsewhere);
      }
      for (const name of others) {
        location = `http://${name}:${target}/next`;
        expect((await send(port, '/')).headers.location, `${host} -> ${name}`).toBe(location);
      }
      location = `http://${host}:${target === 1 ? 2 : target - 1}/next`;
      expect((await send(port, '/')).headers.location).toBe(location);
    }
  });

  it('adds Cockpit, and nobody else, to those a page lets frame it', async () => {
    let own: Record<string, string | string[]> = {};
    const { port } = await proxied(createServer((_req, res) => {
      for (const [name, value] of Object.entries(own)) res.setHeader(name, value);
      res.end();
    }));
    const policyFor = async (options?: string, policy?: string | string[]) => {
      own = { ...(options && { 'X-Frame-Options': options }), ...(policy && { 'Content-Security-Policy': policy }) };
      const { headers } = await send(port, '/');
      expect(headers['x-frame-options']).toBeUndefined();
      return headers['content-security-policy'];
    };
    expect(await policyFor()).toBeUndefined();
    expect(await policyFor('ALLOW-FROM https://a.example')).toBeUndefined();
    expect(await policyFor('DENY')).toBe(`frame-ancestors ${COCKPIT}`);
    expect(await policyFor('sameorigin')).toBe(`frame-ancestors 'self' ${COCKPIT}`);
    expect(await policyFor('DENY', "img-src *")).toBe(`img-src *, frame-ancestors ${COCKPIT}`);
    expect(await policyFor('DENY', "default-src 'self'; frame-ancestors 'none'; img-src *"))
      .toBe(`default-src 'self'; frame-ancestors ${COCKPIT}; img-src *`);
    expect(await policyFor(undefined, ["Frame-Ancestors 'self' https://b.example", "frame-ancestors 'none'"]))
      .toBe(`frame-ancestors 'self' https://b.example ${COCKPIT}, frame-ancestors ${COCKPIT}`);
  });

  it('passes event stream headers on before the first event', async () => {
    const { port } = await proxied(createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
    }));
    const type = await new Promise((resolve) => {
      const req = request({ host: '127.0.0.1', port }, (res) => { resolve(res.headers['content-type']); req.destroy(); });
      req.on('error', () => {});
      req.end();
    });
    expect(type).toBe('text/event-stream');
  });

  it('answers 502 when the service is gone', async () => {
    const gone = createServer();
    const target = await listen(gone);
    servers = [];
    await new Promise((resolve) => gone.close(resolve));
    const { port } = await proxied(target);
    expect((await send(port, '/')).status).toBe(502);
  });

  it('carries WebSockets both ways, without the credential', async () => {
    const service = createServer();
    const sockets = new WebSocketServer({ server: service });
    sockets.on('connection', (socket, req) => {
      socket.send(JSON.stringify({ url: req.url, headers: req.headers }));
      socket.on('message', (data) => socket.send(`echo ${data}`));
    });
    const { port, target } = await proxied(service);
    const client = new WebSocket(`ws://127.0.0.1:${port}/hmr?token=${TOKEN}`, ['vite-hmr'], {
      headers: { host: HOST, origin: `https://${HOST}`, cookie: `cockpit_token=${TOKEN}` },
    });
    const messages: string[] = [];
    client.on('message', (data) => messages.push(String(data)));
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0]).not.toContain(TOKEN);
    expect(JSON.parse(messages[0])).toMatchObject({ url: '/hmr', headers: { host: `localhost:${target}`, origin: `http://localhost:${target}` } });
    expect(client.protocol).toBe('vite-hmr');
    client.send('hi');
    await vi.waitFor(() => expect(messages[1]).toBe('echo hi'));
    client.terminate();
  });

  it('relays a refused upgrade', async () => {
    const service = createServer((_req, res) => { res.statusCode = 403; res.end('no'); });
    const { port } = await proxied(service);
    const status = await new Promise((resolve) => {
      const client = new WebSocket(`ws://127.0.0.1:${port}/`);
      client.on('unexpected-response', (_req, res) => { resolve(res.statusCode); client.terminate(); });
      client.on('error', () => {});
    });
    expect(status).toBe(403);
  });
});
