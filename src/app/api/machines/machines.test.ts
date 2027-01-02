/** `cockpit --on` from the command to the other computer and back (PDR-0016): the CLI, this server, and a target behind the real gate. */
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  // With its drive on Windows: `/tmp` is another folder for a command that runs on another drive.
  const dir = `${process.env.TMPDIR ?? process.env.TEMP ?? '/tmp'}/cockpit-machines-test-${process.pid}`;
  process.env.COCKPIT_HOME = dir;
  return dir;
});

import { answerSecret } from '@cockpit/feature-agent/server/secretRequests';
import { withOnNames } from '@cockpit/feature-agent/server/machines';
import { getRunSnapshot, markRunIdle, releaseRun, rekeyRun, startRun } from '@cockpit/feature-agent/server/sessionRunHub';
import { loadSessionAccess, revokeSessionAccess } from '@cockpit/shared-utils/sessionAccess';
import { cleanupAll, runCli } from '../../../../constraints/cliHarness';
import { createRequestGate } from '../../../lib/auth';
import { GET as LIST, PUT } from './route';
import { POST as GRANT } from './grant/route';
import { GET as ON_GET, POST as ON_POST } from '../on/[machine]/[...path]/route';
import { POST as ISSUE } from '../session-access/route';

type Route = (r: Request) => Promise<Response>;
const servers: Server[] = [];
async function serve(answer: (r: Request) => Promise<Response> | Response, gate?: ReturnType<typeof createRequestGate>) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const decision = gate?.(req, false, false);
    const out = decision && decision.action !== 'pass' ? new Response('no', { status: decision.action === 'deny' ? 401 : 403 })
      : await answer(new Request(`http://x${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body ? { body } : {}) }));
    res.writeHead(out.status, { 'content-type': out.headers.get('content-type') ?? 'text/plain' });
    res.end(await out.text());
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const TARGET = 'studio-server-id';
const TARGET_SESSION = '11111111-0000-4000-8000-000000000000';
/**
 * For a request that is refused: a command that sends one request. `overview` sends two, and
 * when the second arrives after the first was refused, it puts up a card of its own, which
 * the test would answer in place of the next command's.
 */
const ONE_REQUEST = ['--on', 'studio', 'session', TARGET_SESSION, 'status'];
let port: number;
let target: string;
/** What reached the target's app, past its gate. */
let arrived: { method: string; path: string; command: string | null; runId: string | null; body: string }[] = [];

const call = async (route: unknown, method: string, body: unknown, headers = {}) =>
  (await (route as Route)(new Request('http://x/', { method, body: JSON.stringify(body), headers }))).json();

beforeAll(async () => {
  process.env.COCKPIT_SERVER_ID = 'own-server-id';
  await loadSessionAccess(root);
  const targetPort = await serve(async (r) => {
    const { pathname } = new URL(r.url);
    if (pathname === '/api/health') return Response.json({ app: 'cockpit', serverId: TARGET });
    arrived.push({ method: r.method, path: pathname, command: r.headers.get('x-cockpit-command'), runId: r.headers.get('x-cockpit-run-id'), body: await r.text() });
    if (pathname === '/api/session-context') return new Response('<html>', { status: 404, headers: { 'content-type': 'text/html' } });
    return Response.json({ sessionId: TARGET_SESSION, status: 'done', title: 'Tests', engine: 'codex', cwd: '/srv/app', link: '/project?cwd=%2Fsrv%2Fapp', items: [], data: [], sessions: [] });
  }, createRequestGate());
  target = `http://127.0.0.1:${targetPort}`;
  port = await serve((r) => {
    const { pathname } = new URL(r.url);
    if (pathname.startsWith('/api/on/')) return ((r.method === 'GET' ? ON_GET : ON_POST) as unknown as Route)(r);
    if (pathname === '/api/machines') return (LIST as unknown as Route)(r);
    return new Response('', { status: 404 });
  });
});
afterAll(() => { servers.forEach((s) => s.close()); cleanupAll(); delete process.env.COCKPIT_SERVER_ID; rmSync(root, { recursive: true, force: true }); });

let n = 0;
/** A live run of its own session. */
function session() {
  const run = `RUN-${++n}`;
  startRun(run, '/cwd');
  rekeyRun(run, `session-${n}`);
  return { run, sessionId: `session-${n}`, end: () => { markRunIdle(run, 'idle'); releaseRun(run); } };
}
const cli = (argv: string[], run?: string) => runCli(argv, { port, timeoutMs: 20_000, env: run ? { COCKPIT_RUN_ID: run } : {} });

type Frame = { subtype?: string; secretId?: string; question?: { machine?: { id: string; name: string; address: string } } };
const cards = (run: string) => (getRunSnapshot(run)?.events as Frame[]).filter((e) => e.subtype === 'secret_request');
const nextCard = (run: string, count = 1) => vi.waitFor(() => { const all = cards(run); expect(all).toHaveLength(count); return all[count - 1]; }, { timeout: 8000 });

/** What the desktop app does once the user has allowed it. */
async function allow(card: Frame, address = target) {
  process.env.COCKPIT_SERVER_ID = TARGET;
  const issued = await call(ISSUE, 'POST', { label: 'laptop' });
  process.env.COCKPIT_SERVER_ID = 'own-server-id';
  return { issued, result: await call(GRANT, 'POST', { requestId: card.secretId, machineId: issued.serverId, token: issued.credential, addresses: [address, ...issued.addresses] }) };
}

beforeEach(async () => {
  arrived = [];
  await revokeSessionAccess();
  await call(PUT, 'PUT', { machines: [
    { id: TARGET, name: 'Studio', address: 'studio.example.ts.net', online: true },
    { id: 'own-server-id', name: 'Me', address: 'x', online: true },
    { id: 'other', name: 'Build box', address: 'build-box.example.ts.net', online: false },
  ] });
});

describe('cockpit --on', () => {
  it('asks once per session, then runs there; the answer reads as from there', async () => {
    const s = session();
    const first = cli(ONE_REQUEST, s.run);
    const card = await nextCard(s.run);
    expect(card.question?.machine).toEqual({ id: TARGET, name: 'Studio', address: 'studio.example.ts.net' });
    expect(arrived).toEqual([]);
    expect((await allow(card)).result).toEqual({ reachable: true });
    const r = await first;
    expect(r.code, r.stderr).toBe(0);
    expect(arrived).toHaveLength(1);
    expect(r.stdout).toContain(`${target}/project?cwd=%2Fsrv%2Fapp`);

    writeFileSync(join(root, 'brief.md'), 'Run the tests');
    const sent = await cli(['session', 'delegate', '--engine', 'codex', '--cwd', '/srv/app', '--brief', join(root, 'brief.md'), '--on', 'studio'], s.run);
    expect(sent.code, sent.stderr).toBe(0);
    expect(sent.stdout).toContain(`cockpit --on studio session ${TARGET_SESSION} wait`);
    const last = arrived.at(-1)!;
    expect(last).toMatchObject({ method: 'POST', path: '/api/sessions/delegate', command: 'session delegate', runId: null });
    expect(JSON.parse(last.body)).toEqual({ cwd: '/srv/app', engine: 'codex', prompt: 'Run the tests' });
    expect(cards(s.run)).toHaveLength(1);
    expect(JSON.parse((await cli(['machine', 'list', '--json'], s.run)).stdout).machines)
      .toMatchObject([{ on: 'studio', allowed: true }, { on: 'build-box', allowed: false }]);
    s.end();
  }, 60_000);

  it('sends nothing without approval: declined, answered without a credential, or from another session', async () => {
    const s = session();
    const declined = cli(ONE_REQUEST, s.run);
    await Effect.runPromise(answerSecret((await nextCard(s.run)).secretId!, null));
    expect(await declined).toMatchObject({ code: 2, stderr: expect.stringContaining('did not allow') });

    // Any script in the page can post this; it is not the app's credential.
    const faked = cli(ONE_REQUEST, s.run);
    await Effect.runPromise(answerSecret((await nextCard(s.run, 2)).secretId!, 'yes'));
    expect((await faked).code).toBe(2);

    const allowed = cli(['--on', 'studio', 'overview'], s.run);
    await allow(await nextCard(s.run, 3));
    await allowed;
    expect(arrived).toHaveLength(2); // both requests of `overview`, on one card
    expect(cards(s.run)).toHaveLength(3);

    arrived = [];
    const other = session();
    const denied = cli(ONE_REQUEST, other.run);
    await Effect.runPromise(answerSecret((await nextCard(other.run)).secretId!, null));
    expect((await denied).code).toBe(2);
    const outside = await cli(['--on', 'studio', 'overview']);
    expect(outside).toMatchObject({ code: 2, stderr: expect.stringContaining('only from a chat session') });
    expect(arrived).toEqual([]);
    s.end(); other.end();
  }, 60_000);

  it('asks again after the target took it back', async () => {
    const s = session();
    const first = cli(['--on', 'studio', 'overview'], s.run);
    await allow(await nextCard(s.run));
    await first;
    await revokeSessionAccess();
    arrived = [];
    const again = cli(ONE_REQUEST, s.run);
    const card = await nextCard(s.run, 2);
    expect(arrived).toEqual([]);
    await Effect.runPromise(answerSecret(card.secretId!, null));
    expect((await again).code).toBe(2);
    s.end();
  }, 60_000);

  it('keeps the card open when this computer cannot reach the target, or another one answers there', async () => {
    const s = session();
    const waiting = cli(['--on', 'studio', 'overview'], s.run);
    const card = await nextCard(s.run);
    expect((await allow(card, 'http://127.0.0.1:1')).result).toEqual({ reachable: false });
    const stranger = await serve(() => Response.json({ app: 'cockpit', serverId: 'someone-else' }));
    expect((await allow(card, `http://127.0.0.1:${stranger}`)).result).toEqual({ reachable: false });
    expect((await allow(card)).result).toEqual({ reachable: true });
    expect((await waiting).stderr).not.toContain('did not allow');
    s.end();
  }, 60_000);

  it('names the known computers for an unknown one, and says when Cockpit there is too old', async () => {
    const s = session();
    expect(await cli(['--on', 'nas', 'overview'], s.run)).toMatchObject({ code: 2, stderr: expect.stringContaining('known: studio, build-box') });
    expect(arrived).toEqual([]);
    const old = cli(['--on', 'studio', 'session', TARGET_SESSION, 'context'], s.run);
    await allow(await nextCard(s.run));
    expect((await old).stderr).toContain('update Cockpit there');
    s.end();
  }, 60_000);

  it('gives computers of one name different names', () => {
    const m = (id: string, name: string) => ({ id, name, address: '', online: true });
    expect(withOnNames([m('1', 'Windows PC'), m('2', 'windows-pc'), m('3', '工作站'), m('4', '!!')]).map((x) => x.on))
      .toEqual(['windows-pc', 'windows-pc-2', '工作站', 'computer']);
  });
});
