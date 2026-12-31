/**
 * Constraint: a CLI list never drops items without saying so (PDR-0004).
 *
 * An agent piped `cockpit task list | head -50`, saw 50 lines of a list that
 * printed five lines per task, and concluded there were ten tasks. Others
 * stopped at a server's silent cap (session search kept 10 of 30 hits). The
 * contract (bin/cli/list.mjs), for every verb the registry marks `list`:
 *
 *   - stdout is one line per item (no item spills onto a second line);
 *   - stderr carries one `# ` summary line with the count, BEFORE the items —
 *     pipes never see it, and output cut at its tail (`2>&1 | head`, a tool
 *     keeping the head of long output) still has it;
 *   - `--json` carries `total`, `truncated` and `next`;
 *   - a server page that is not the whole list says `1-N of TOTAL` and names
 *     the command for the rest, and that command fetches the next page.
 *
 * Every list endpoint answers here with items whose text spans lines, so a
 * renderer that forgets to flatten one fails the line count.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'child_process';
import {
  callerEnv, cleanupAll, ENTRY, GENERIC_BODY, homeFor, loadRegistry, runCli, startStub,
  type Hit, type Registry, type Verb,
} from './cliHarness';

/** Items per page, and how many exist for the lists the server pages. */
const PAGE = 3;
const TOTAL = 7;
const ML = 'two\nlines';

interface Page { offset: number; count: number; total: number }
interface Fixture {
  /** endpoint path → body for this page */
  routes: Record<string, (page: Page, hit: Hit) => unknown>;
  /** items one run shows when the list is complete (default PAGE) */
  count?: number;
  text?: boolean;
}

const range = (p: Page) => Array.from({ length: p.count }, (_, i) => p.offset + i);
const sym = (i: number) => ({ filePath: `src/f${i}.ts`, startLine: i + 1, endLine: i + 2, declLine: i + 1, qualifiedName: `fn${i}`, name: `fn${i}`, kind: 'function' });
const wrap = (data: unknown) => ({ ok: true, data });

const FIXTURES: Record<string, Fixture> = {
  'alias list': { routes: { '/api/terminal/aliases': (p) => ({ aliases: Object.fromEntries(range(p).map((i) => [`a${i}`, ML])) }) } },
  'browser tabs': { routes: { '/api/browser/tabs': (p) => wrap(range(p).map((i) => ({ shortId: `t${i}aa`, title: ML, url: `http://x/${i}`, origin: 'opened', active: false }))) } },
  'browser list': { routes: { '/api/browser/list': (p) => wrap(range(p).map((i) => ({ shortId: `b${i}aa`, kind: 'tab', connected: false, origin: 'opened', title: ML, url: `http://x/${i}` }))) } },
  'session list': { routes: { '/api/sessions/recent': (p) => ({ sessions: range(p).map((i) => ({ sessionId: `s-${i}`, status: 'idle', engine: 'claude', title: ML, cwd: '/tmp', lastActive: i, starred: i === 0 })) }) } },
  'session tools': {
    routes: {
      '/api/session-by-path': (p) => ({
        total: p.total, offset: p.offset,
        calls: range(p).map(i => ({ toolRef: `ref-${i}`, turn: i + 1, name: 'Bash', preview: ML })),
      }),
    },
  },
  'session search': {
    routes: {
      '/api/sessions/search': (p) => ({
        terms: ['probe'], corpus: {}, total: p.total, offset: p.offset, truncated: p.offset + p.count < p.total,
        results: range(p).map((i) => ({ sessionId: `s-${i}`, updatedAt: 0, engine: 'claude', title: ML, cwd: '/tmp', snippets: [ML] })),
      }),
    },
  },
  'task list': { routes: { '/api/scheduled-tasks': (p) => ({ tasks: range(p).map((i) => ({ id: `task-${i}`, type: 'interval', intervalMinutes: 60, message: ML, cwd: '/tmp', sessionId: 's', paused: i % 2 === 0 })) }) } },
  'comment list': { routes: { '/api/comments': (p) => ({ comments: range(p).map((i) => ({ id: `comment-${i}-probe`, filePath: `f${i}.ts`, startLine: 1, endLine: 2, selectedText: ML, content: ML, createdAt: i })) }) } },
  'activity list': {
    routes: {
      '/api/activity': (p) => ({
        total: p.total, offset: p.offset, truncated: p.offset + p.count < p.total,
        entries: range(p).map((i) => ({ at: i, caller: 'probe', command: 'task add', cwd: '/tmp' })),
      }),
    },
  },
  // Sessions and tasks from one endpoint, terminals from another: one list.
  'overview list': {
    count: PAGE * 2,
    routes: {
      '/api/overview': (p) => ({ items: range(p).map((i) => ({ kind: 'waiting', waitingFor: 'reply', sessionId: `s-${i}`, title: ML, cwd: '/tmp', at: i, unread: false, ending: ML })) }),
      '/api/terminal/list': (p) => wrap(range(p).map((i) => ({ shortId: `x${i}aa`, running: true, command: ML }))),
    },
  },
  'overview wait': { routes: { '/api/overview/news': (p) => ({ cursor: 'c0ffee00', forgotten: false, items: range(p).map((i) => ({ kind: 'finished', sessionId: `s-${i}`, title: ML, cwd: '/tmp', at: i, unread: true, ending: ML })) }) } },
  'project list': { routes: { '/api/projects': (p) => ({ projects: range(p).map((i) => ({ cwd: `/tmp/${ML}${i}`, starred: i === 0 })), activeIndex: 0, collapsed: false }) } },
  'bot list': { routes: { '/api/bots': (p) => range(p).map((i) => ({ name: `bot${i}`, valid: true, description: ML, path: '/tmp' })) } },
  'session prs': { routes: { '/api/session-pull-requests': (p) => ({ pullRequests: range(p).map((i) => ({ url: `https://example.com/o/r/pull/${i}`, repo: 'o/r', number: i, title: ML })) }) } },
  'html list': { routes: { '/api/html-apps': (p) => range(p).map((i) => ({ name: `app${i}`, title: ML, description: ML, path: '/tmp/a.html', valid: true })) } },
  'machine list': { routes: { '/api/machines': (p) => ({ machines: range(p).map((i) => ({ id: `m${i}`, on: `m-${i}`, name: ML, address: 'x', online: true, allowed: false })) }) } },
  'model list': { routes: { '/api/models': (p) => ({ engines: [{ engine: 'claude', models: range(p).map((i) => ({ id: `m${i}`, label: ML })) }] }) } },
  // Two endpoints, one list.
  'skill list': {
    count: PAGE * 2,
    routes: {
      '/api/skills/builtin': (p) => range(p).map((i) => ({ name: `b${i}`, description: ML })),
      '/api/skills': (p) => range(p).map((i) => ({ name: `r${i}`, description: ML, path: '/tmp', valid: true })),
    },
  },
  'terminal list': { routes: { '/api/terminal/list': (p) => wrap(range(p).map((i) => ({ shortId: `x${i}aa`, running: true, command: ML }))) } },
  'connection list': { routes: { '/api/connection/list': (p) => wrap(range(p).map((i) => ({ type: 'terminal', shortId: `c${i}aa`, title: ML, projectCwd: '/tmp', command: ML }))) } },
  'codegraph search': {
    routes: {
      '/api/projectGraph/search': (p) => ({
        files: [], offset: p.offset, totals: { files: 0, symbols: p.total },
        symbols: range(p).map((i) => ({ target: sym(i) })), filtered: { tests: 0 },
      }),
    },
  },
  'codegraph symbols': { routes: { '/api/projectGraph/symbols': (p) => ({ symbols: range(p).map(sym), filtered: { tests: 0 } }) } },
  'codegraph callers': { routes: { '/api/projectGraph/callers': (p) => ({ callers: range(p).map((i) => ({ caller: sym(i), callLines: [1] })) }) } },
  'codegraph callees': { routes: { '/api/projectGraph/callees': (p) => ({ callees: range(p).map((i) => ({ callee: sym(i), callLines: [1] })) }) } },
  'codegraph impact': { routes: { '/api/projectGraph/impact': (p) => ({ nodes: range(p).map((i) => ({ depth: 1, symbol: sym(i) })), truncated: false }) } },
  'codegraph file': { routes: { '/api/projectGraph/file': (p) => ({ symbols: range(p).map((i) => ({ ...sym(i), children: [] })) }) } },
  'codegraph coedit': { routes: { '/api/projectGraph/coedit': (p) => ({ totalCommits: 10, history: range(p).map((i) => ({ filePath: `f${i}.ts`, cooccurrence: 2 })), uncommitted: [] }) } },
  'codegraph related': { routes: { '/api/projectGraph/related': (p) => ({ results: range(p).map((i) => ({ ...sym(i), score: 0.5, relations: [{ type: 'caller' }] })) }) } },
  'codegraph affected': {
    text: true,
    routes: {
      '/api/projectGraph/affected': (p, hit) => (JSON.parse(hit.body).format === 'plain'
        ? range(p).map((i) => `t${i}.test.ts`).join('\n') + '\n'
        : { testFiles: range(p).map((i) => `t${i}.test.ts`) }),
    },
  },
  'codegraph clones': {
    routes: {
      '/api/projectGraph/clones': (p) => ({
        total: p.total, offset: p.offset, truncated: p.offset + p.count < p.total,
        groups: range(p).map((i) => ({ id: i, members: [] })),
      }),
    },
  },
  'codegraph crap': {
    routes: {
      '/api/projectGraph/crap': (p) => ({
        total: p.total, offset: p.offset, truncated: p.offset + p.count < p.total,
        functions: range(p).map((i) => ({ ...sym(i), complexity: 1, crap: null })),
      }),
    },
  },
};

let reg: Registry;
let port: number;
let hits: Hit[];

function offsetOf(hit: Hit): number {
  if (hit.url === '/api/session-by-path') return JSON.parse(hit.body).tools?.offset ?? 0;
  const q = new URL(hit.url, 'http://x').searchParams.get('offset');
  return q ? Number(q) : 0;
}

beforeAll(async () => {
  reg = await loadRegistry();
  const stub = await startStub((hit) => {
    const path = hit.url.split('?')[0];
    for (const [name, fx] of Object.entries(FIXTURES)) {
      const route = fx.routes[path];
      if (!route) continue;
      const paged = !!listed().find((l) => l.name === name)?.verb.list?.pages;
      const total = paged ? TOTAL : PAGE;
      const offset = paged ? offsetOf(hit) : 0;
      const body = route({ offset, count: Math.max(0, Math.min(PAGE, total - offset)), total }, hit);
      return typeof body === 'string' ? { body, contentType: 'text/plain' } : { body };
    }
    return { body: GENERIC_BODY };
  });
  port = stub.port;
  hits = stub.hits;
});
afterAll(cleanupAll);

type ListVerb = Verb & { list?: { key: string; pages?: boolean; document?: boolean } };
function listed(): Array<{ name: string; argv: string[]; verb: ListVerb }> {
  const out = [];
  for (const d of reg.DOMAINS) {
    for (const v of [...d.collection, ...d.instance] as ListVerb[]) {
      if (v.list) out.push({ name: `${d.name} ${v.verb}`, argv: [d.name, ...v.probe], verb: v });
    }
  }
  return out;
}

const summaryOf = (stderr: string) => stderr.split('\n').filter((l) => /^# \S/.test(l) && !/^# (next|start|test|tests left)/.test(l));

describe('CliListsSayHowMany', () => {
  it('every listing verb is marked, and every marked verb has a fixture here', () => {
    const names = new Set(listed().map((l) => l.name));
    for (const d of reg.DOMAINS) {
      for (const v of d.collection) {
        if (['list', 'tabs', 'search'].includes(v.verb)) expect(names, `${d.name} ${v.verb} is a list: mark it in the registry`).toContain(`${d.name} ${v.verb}`);
      }
    }
    for (const n of names) expect(Object.keys(FIXTURES), `${n} needs a fixture in this test`).toContain(n);
  });

  it('human output: one stdout line per item and a count on stderr', async () => {
    const failures: string[] = [];
    for (const { name, argv, verb } of listed()) {
      const r = await runCli(argv, { port });
      const fx = FIXTURES[name];
      const count = fx.count ?? PAGE;
      const summary = summaryOf(r.stderr);
      if (r.code !== 0) { failures.push(`${name}: exit ${r.code}\n${r.stderr}`); continue; }
      if (summary.length !== 1) { failures.push(`${name}: expected one "# " summary on stderr, got ${JSON.stringify(r.stderr)}`); continue; }
      if (verb.list!.pages) {
        if (!summary[0].includes(`1-${count} of ${TOTAL}`) || !/ — rest: \S/.test(summary[0])) failures.push(`${name}: a page must say "1-${count} of ${TOTAL} … — rest: <command>": ${summary[0]}`);
      } else if (!new RegExp(`(^# |\\D)${count} `).test(summary[0])) {
        failures.push(`${name}: summary must count ${count}: ${summary[0]}`);
      }
      if (verb.list!.document) {
        const doc = JSON.parse(r.stdout);
        if (doc[verb.list!.key]?.length !== count) failures.push(`${name}: document carries ${doc[verb.list!.key]?.length} items`);
      } else {
        const lines = r.stdout.split('\n').filter(Boolean);
        if (lines.length !== count) failures.push(`${name}: ${lines.length} stdout lines for ${count} items:\n${r.stdout}`);
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('the count comes before the items when stdout and stderr share one stream', async () => {
    const home = homeFor(port);
    const merged = (argv: string[]) => new Promise<string>((resolve) => {
      const child = spawn('sh', ['-c', `"${process.execPath}" "${ENTRY}" "$@" 2>&1`, 'sh', ...argv], {
        cwd: home,
        env: callerEnv({ COCKPIT_HOME: home, PORT: String(port), COCKPIT_NO_OPEN: '1' }),
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('exit', () => resolve(out));
    });
    const failures: string[] = [];
    for (const { name, argv } of listed()) {
      const lines = (await merged(argv)).split('\n').filter(Boolean);
      const first = lines.findIndex((l) => !/^# (tests left|test\t)/.test(l));
      if (!/^# \S/.test(lines[first] ?? '')) failures.push(`${name}: first line is not the count:\n${lines.slice(0, 3).join('\n')}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('--json: the items, total, truncated and next', async () => {
    const failures: string[] = [];
    for (const { name, argv, verb } of listed()) {
      const r = await runCli([...argv, '--json'], { port });
      const fx = FIXTURES[name];
      const count = fx.count ?? PAGE;
      let doc;
      try { doc = JSON.parse(r.stdout); } catch { failures.push(`${name}: not one JSON document: ${r.stdout}`); continue; }
      const { key, pages } = verb.list!;
      const want = { total: pages ? TOTAL : count, truncated: !!pages };
      if (doc[key]?.length !== count) failures.push(`${name}: .${key} has ${doc[key]?.length} items, want ${count}`);
      if (doc.total !== want.total || doc.truncated !== want.truncated) failures.push(`${name}: total ${doc.total} truncated ${doc.truncated}, want ${JSON.stringify(want)}`);
      if (pages ? !doc.next?.command?.includes(`--offset ${count}`) : doc.next !== null) failures.push(`${name}: next ${JSON.stringify(doc.next)}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('the command a page names fetches the rest', async () => {
    const failures: string[] = [];
    for (const { name, argv, verb } of listed().filter((l) => l.verb.list?.pages)) {
      let page = await runCli(argv, { port });
      let seen = verb.list!.document ? JSON.parse(page.stdout)[verb.list!.key].length : page.stdout.split('\n').filter(Boolean).length;
      for (let guard = 0; guard < 5; guard++) {
        const rest = summaryOf(page.stderr)[0]?.match(/ — rest: (.+)$/)?.[1];
        if (!rest) break;
        const words = rest.split(' ');
        if (words[0] !== 'cockpit') { failures.push(`${name}: next command must start with the CLI name: ${rest}`); break; }
        const before = hits.length;
        page = await runCli(words.slice(1), { port });
        const sent = hits.slice(before).map(offsetOf);
        if (!sent.includes(seen)) failures.push(`${name}: "${rest}" asked for offset ${sent.join(',')}, want ${seen}`);
        seen += verb.list!.document ? JSON.parse(page.stdout)[verb.list!.key].length : page.stdout.split('\n').filter(Boolean).length;
      }
      if (seen !== TOTAL) failures.push(`${name}: following the pages reached ${seen} of ${TOTAL}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);
});
