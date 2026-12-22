/**
 * Constraint: CliWritesLandOnTheActivityLedger (invariant, L3) — PDR-0004.
 *
 * The board shows what `cockpit` commands changed, from any caller, so the user
 * can come back to it. That only holds if the record is made at one place no
 * command can bypass:
 *   - the CLI names a write on the wire: every registry verb `recorded` (a
 *     write to something Cockpit keeps) sends `x-cockpit-command: <domain>
 *     <verb>` on its changing (non-GET) request; a read, or a page action
 *     (`page`: a click, a typed value, a script — the page changes, nothing on
 *     the board does), sends it on none. The name comes from the registry at
 *     the dispatcher, never from a handler;
 *   - `page` marks only writes, and only browser verbs: pages live there;
 *   - the server records at its request entry (activityLedger.mjs, wired in
 *     server.mjs): a named, answered (2xx) change becomes one line with the
 *     caller, the command, the link the answer carried and the project — from
 *     that link, else from the live agent run that called; a failed answer, a
 *     read, or a request the CLI did not name is never recorded.
 *
 * Why: before the ledger, an agent in another terminal could create tasks,
 * terminals and snapshots and nothing on the board said who did what. Then
 * every page action went on it too: one web test filled it with 400
 * `browser evaluate` rows and no project, burying the 24 changes that mattered.
 */
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, cleanupAll, probesOf, loadRegistry, runCli, startStub, type Registry } from './cliHarness';

const LEDGER = join(ROOT, 'packages/shared/utils/src/activityLedger.mjs');

interface Entry { at: number; caller: string; command: string; runId?: string; link?: string; cwd?: string }
interface Ledger {
  createActivityLedger(home: string, opts?: { onAppend?: (e: Entry) => void; cwdOfRun?: (runId: string) => string | undefined }): {
    observe(req: IncomingMessage, res: ServerResponse): void;
    append(e: Entry): Promise<void>;
    file: string;
  };
  readActivity(home: string, limit?: number): Promise<Entry[]>;
  readActivityPage(home: string, limit?: number, offset?: number): Promise<{ entries: Entry[]; total: number }>;
}

let reg: Registry;
let ledger: Ledger;
const homes: string[] = [];
beforeAll(async () => {
  reg = await loadRegistry();
  ledger = (await import(pathToFileURL(LEDGER).href)) as Ledger;
});
afterAll(() => {
  cleanupAll();
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});

const tempHome = () => {
  const h = mkdtempSync(join(tmpdir(), 'cockpit-ledger-'));
  homes.push(h);
  return h;
};

describe('CliWritesLandOnTheActivityLedger', () => {
  it('every write names itself on its changing request; no read does', async () => {
    const problems: string[] = [];
    for (const ex of probesOf(reg)) {
      const { port, hits } = await startStub();
      const r = await runCli(ex.argv, { port, env: {} });
      const name = `${ex.domain} ${ex.verb.verb}`;
      const named = hits.filter((h) => h.headers['x-cockpit-command'] !== undefined);
      const where = `cockpit ${ex.argv.join(' ')}`;
      if (r.fellThrough) { problems.push(`${where}: not a command`); continue; }
      if (reg.recorded(ex.verb)) {
        if (!hits.some((h) => h.method !== 'GET' && h.headers['x-cockpit-command'] === name)) {
          problems.push(`${where}: no non-GET request named "${name}"`);
        }
        for (const h of named) {
          if (h.headers['x-cockpit-command'] !== name) problems.push(`${where}: named "${h.headers['x-cockpit-command']}"`);
        }
      } else if (named.length > 0) {
        problems.push(`${where}: ${ex.verb.page ? 'a page action' : 'a read'} sent x-cockpit-command`);
      }
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('page marks only writes, and only browser verbs', () => {
    const problems: string[] = [];
    for (const p of probesOf(reg)) {
      if (p.verb.page && !p.verb.writes) problems.push(`${p.domain} ${p.verb.verb}: page without writes`);
      if (p.verb.page && p.domain !== 'browser') problems.push(`${p.domain} ${p.verb.verb}: page outside browser`);
    }
    expect(problems).toEqual([]);
    expect(reg.recorded({ verb: 'x', summary: '', writes: true, page: true, probe: [] })).toBe(false);
  });

  it('the server entry records named, answered changes — and nothing else', async () => {
    const home = tempHome();
    const appended: Entry[] = [];
    const runs: Record<string, string> = { 'run-1': '/tmp/run-proj' };
    const l = ledger.createActivityLedger(home, { onAppend: (e) => appended.push(e), cwdOfRun: (id) => runs[id] });
    const server = createServer((req, res) => {
      l.observe(req, res);
      const q = new URL(req.url ?? '/', 'http://x').searchParams;
      res.writeHead(Number(q.get('status') ?? 200), { 'content-type': 'application/json' });
      // As Next writes: Uint8Array views, not Buffers.
      res.write(new Uint8Array(Buffer.from('{"ok":true')));
      res.end(q.get('link') === '0' ? '}' : ',"link":"/project?cwd=%2Ftmp%2Fproj&sessionId=s1&view=agent"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const send = (method: string, query: string, headers: Record<string, string>) =>
      new Promise<void>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, method, path: `/api/x?${query}`, headers }, (res) => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
        req.end(method === 'GET' ? undefined : '{}');
      });
    const named = { 'x-cockpit-caller': 'agent-a', 'x-cockpit-command': 'task add', 'x-cockpit-run-id': 'run-1' };
    try {
      await send('POST', 'status=200', named);
      await send('POST', 'status=400', named);                       // failed answer
      await send('GET', 'status=200', named);                        // a read
      await send('POST', 'status=200', { 'x-cockpit-caller': 'ui' }); // not a CLI write
      await send('POST', 'status=200&link=0', named);                // no link: the run's project
      await send('POST', 'status=200&link=0', { ...named, 'x-cockpit-run-id': 'gone' }); // run unknown
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      server.close();
    }
    const entries = await ledger.readActivity(home);
    // Newest first. A link's project wins over the run's: it names where the change landed.
    expect(entries.map(({ at: _at, ...rest }) => rest)).toEqual([
      { caller: 'agent-a', command: 'task add', runId: 'gone' },
      { caller: 'agent-a', command: 'task add', runId: 'run-1', cwd: '/tmp/run-proj' },
      { caller: 'agent-a', command: 'task add', runId: 'run-1', link: '/project?cwd=%2Ftmp%2Fproj&sessionId=s1&view=agent', cwd: '/tmp/proj' },
    ]);
    expect(appended).toHaveLength(3);
  });

  it('pages newest first: total counts the ledger, offset + limit pick the page', async () => {
    const home = tempHome();
    const l = ledger.createActivityLedger(home);
    for (let i = 0; i < 7; i++) await l.append({ at: i, caller: 'c', command: `n ${i}` });
    const pages = [];
    for (let offset = 0; offset < 7; offset += 3) {
      const page = await ledger.readActivityPage(home, 3, offset);
      expect(page.total).toBe(7);
      pages.push(...page.entries.map((e) => e.at));
    }
    expect(pages).toEqual([6, 5, 4, 3, 2, 1, 0]);
  });

  it('the ledger stays bounded and reads newest first', async () => {
    const home = tempHome();
    const l = ledger.createActivityLedger(home);
    const old = JSON.stringify({ at: 1, caller: 'old', command: 'x y', link: '/project?cwd=%2F' + 'a'.repeat(1200) });
    writeFileSync(l.file, `${old}\n`.repeat(1900));               // > 2 MB
    await l.append({ at: 2, caller: 'new', command: 'task add' });
    const lines = readFileSync(l.file, 'utf8').split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(1);
    expect(readFileSync(l.file).length).toBeLessThanOrEqual(1024 * 1024);
    const [newest] = await ledger.readActivity(home, 1);
    expect(newest).toMatchObject({ caller: 'new', command: 'task add' });
  });
});
