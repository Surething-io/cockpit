/**
 * Constraint: OriginGateOnEveryEntry (relationship / permission, L4).
 *
 * `checkOriginGate` in src/lib/auth.ts is the boundary for every request the
 * server accepts: the Host check (DNS rebinding) and the Origin check (CSRF /
 * cross-site WebSocket). All Cockpit listeners use a single server factory.
 * Both entry points in that factory must call the shared request gate first: the HTTP request
 * handler and the WebSocket upgrade handler.
 *
 * Why: the docs used to name the extra Origin check on /ws/bash in
 * src/lib/wsServer.ts as "the only gate", which pointed future edits at the
 * wrong file. This check pins the real boundary where it lives.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { createRequestGate } from '../src/lib/auth';

const SERVER = readFileSync(join(__dirname, '..', 'server.mjs'), 'utf8');

/** Body of the first `{ … }` block that starts at or after `from`. */
function blockAfter(text: string, from: number): string {
  const open = text.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error('unbalanced braces');
}

/** First non-comment statement of a block. */
function firstStatement(body: string): string {
  return body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('//')) ?? '';
}

describe('OriginGateOnEveryEntry', () => {
  it('server.mjs uses one HTTP server factory and one upgrade handler', () => {
    expect(SERVER.match(/\bcreateServer\(/g) ?? []).toHaveLength(1);
    expect(SERVER.match(/\.on\(\s*['"]upgrade['"]/g) ?? []).toHaveLength(1);
  });

  it('the HTTP request handler calls the shared request gate first', () => {
    const body = blockAfter(SERVER, SERVER.search(/\bcreateServer\(/));
    expect(firstStatement(body)).toMatch(/gateRequest\(req, direct, false, tailnetProxy\)/);
  });

  it('the upgrade handler calls the shared request gate first', () => {
    const body = blockAfter(SERVER, SERVER.search(/\.on\(\s*['"]upgrade['"]/));
    expect(firstStatement(body)).toMatch(/gateRequest\(req, direct, true, tailnetProxy\)/);
  });

  it('the request gate passes on what the browser says about who is asking', () => {
    const gate = createRequestGate();
    const ask = (headers: Record<string, string>) => gate(
      { method: 'GET', url: '/api/projects', headers: { host: 'localhost:3457', ...headers }, socket: { remoteAddress: '127.0.0.1' } } as never, false, false).action;
    expect(ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' })).toBe('forbidden');
    expect(ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' })).toBe('forbidden');
    expect(ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).toBe('pass');
    expect(ask({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })).toBe('pass');
  });

  it('every page of ours says who may frame it, and the unused image endpoint is off', async () => {
    const handler = SERVER.slice(SERVER.indexOf('function createCockpitServer('), SERVER.indexOf("server.on('upgrade'"));
    const header = handler.indexOf("res.setHeader('Content-Security-Policy', FRAME_ANCESTORS)");
    expect(header).toBeGreaterThan(handler.indexOf('localPort.request(req, res)'));
    expect(header).toBeLessThan(handler.indexOf('handleBrowserApi(req, res)'));
    // Browsers send Sec-Fetch-* over https and to localhost only: this covers plain http elsewhere.
    expect(SERVER).toMatch(/FRAME_ANCESTORS = "frame-ancestors 'self' http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*"/);
    const { default: config } = await import('../next.config.mjs');
    expect((await config('phase-production-server')).images).toEqual({ unoptimized: true });
  });
});
