/**
 * Constraint: CliRegistrySingleSource (architecture rule, L2 + L3) — ADR-0005.
 *
 * `bin/cli/registry.mjs` is the one place that says what the CLI can do:
 *   - every domain is well-formed and every verb carries a runnable probe;
 *   - every endpoint a verb names is a real route (a Next route file exporting
 *     that method, or a prefix the custom server intercepts in server.mjs);
 *   - bin/cockpit.mjs routes from the registry, not from its own list of names;
 *     the commands that run Cockpit itself are the exception, so those it routes and
 *     those the registry lists are the same set, and none shares a domain's name;
 *   - `--help`, `--help --json` and `cockpit guide --full` render the registry: every
 *     domain and verb, nothing else, with the output version.
 *
 * Why: dispatch used to be a chain of `argv[2] === '…'` checks plus a hand-kept
 * `knownCommands` set, and every client wrote its own help. A command was a new
 * ~200-line file, so agents were taught curl instead; codegraph kept its own
 * SUBCMDS / HTTP_ONLY lists to stay in step with one skill.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ENTRY, ROOT, cleanupAll, probesOf, loadRegistry, runCli, startStub,
  type Registry,
} from './cliHarness';

let reg: Registry;
let port: number;
beforeAll(async () => {
  reg = await loadRegistry();
  ({ port } = await startStub());
});
afterAll(cleanupAll);

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Path prefixes server.mjs answers itself (`req.url?.startsWith('/api/x/') && req.method === 'POST'`). */
function customServerPrefixes(): Array<{ prefix: string; method: string }> {
  const src = readFileSync(join(ROOT, 'server.mjs'), 'utf8');
  const re = /req\.url\?\.startsWith\('(\/api\/[^']+)'\)\s*&&\s*req\.method\s*===\s*'([A-Z]+)'/g;
  return [...src.matchAll(re)].map((m) => ({ prefix: m[1], method: m[2] }));
}

/** The module a route shim re-exports from, resolved to a file. */
function resolveShim(shimSrc: string): string | null {
  const m = shimSrc.match(/from\s+['"]@cockpit\/feature-([\w-]+)\/server\/([^'"]+)['"]/);
  if (!m) return null;
  const base = join(ROOT, 'packages/feature', m[1], 'src/server', m[2]);
  for (const f of [`${base}.ts`, join(base, 'index.ts')]) if (existsSync(f)) return f;
  return null;
}

function exportsMethod(src: string, method: string): boolean {
  return new RegExp(`export\\s+(const|async\\s+function|function)\\s+${method}\\b`).test(src)
    || new RegExp(`export\\s*\\{[^}]*\\b${method}\\b[^}]*\\}`).test(src);
}

function routeProblem(method: string, path: string): string | null {
  if (!HTTP_METHODS.includes(method)) return `unknown method ${method}`;
  if (customServerPrefixes().some((p) => path.startsWith(p.prefix) && p.method === method)) return null;
  const shim = join(ROOT, 'src/app', path, 'route.ts');
  if (!existsSync(shim)) return `no route file src/app${path}/route.ts`;
  const shimSrc = readFileSync(shim, 'utf8');
  if (exportsMethod(shimSrc, method)) return null;
  const target = resolveShim(shimSrc);
  if (!target) return `route shim for ${path} re-exports from a module this check cannot resolve`;
  return exportsMethod(readFileSync(target, 'utf8'), method) ? null : `${path} does not export ${method}`;
}

describe('CliRegistrySingleSource — the registry itself', () => {
  it('is well-formed: unique domains, unique verbs per domain, a runnable probe on every verb', () => {
    expect(Number.isInteger(reg.OUTPUT_VERSION) && reg.OUTPUT_VERSION > 0).toBe(true);
    const names = reg.DOMAINS.map((d) => d.name);
    expect(new Set(names).size, 'duplicate domain').toBe(names.length);
    for (const d of reg.DOMAINS) {
      expect(d.summary, `${d.name}.summary`).toBeTruthy();
      expect(Array.isArray(d.collection) && Array.isArray(d.instance), `${d.name} verb lists`).toBe(true);
      if (d.instance.length) expect(d.idPattern, `${d.name} has instance verbs but no idPattern`).toBeInstanceOf(RegExp);
      const verbs = [...d.collection, ...d.instance].map((v) => v.verb);
      expect(new Set(verbs).size, `duplicate verb in ${d.name}`).toBe(verbs.length);
      for (const v of [...d.collection, ...d.instance]) {
        expect(v.summary, `${d.name} ${v.verb}.summary`).toBeTruthy();
        expect(typeof v.writes, `${d.name} ${v.verb}.writes`).toBe('boolean');
        expect(Array.isArray(v.probe) && v.probe.length > 0, `${d.name} ${v.verb}.probe`).toBe(true);
      }
    }
  });

  it('every endpoint a verb names is a real route', () => {
    const problems: string[] = [];
    for (const ex of probesOf(reg)) {
      const ep = ex.verb.endpoint;
      if (!ep) continue;
      const p = routeProblem(ep.method, ep.path);
      if (p) problems.push(`${ex.domain} ${ex.verb.verb}: ${p}`);
    }
    expect(problems).toEqual([]);
  });

  it('covers the first command set of PDR-0004', () => {
    const has = (domain: string, verb: string) => reg.DOMAINS.some(
      (d) => d.name === domain && [...d.collection, ...d.instance].some((v) => v.verb === verb),
    );
    const missing = [
      ['session', 'delegate'], ['session', 'search'], ['session', 'status'], ['session', 'wait'],
      ['session', 'stop'], ['session', 'send'],
      ['task', 'add'], ['task', 'list'], ['task', 'pause'], ['task', 'resume'], ['task', 'run'],
      ['task', 'edit'], ['task', 'rm'], ['task', 'read'],
      ['snapshot', 'mark'], ['snapshot', 'diff'], ['snapshot', 'restore'],
      ['codegraph', 'search'], ['codegraph', 'symbols'], ['codegraph', 'callers'], ['codegraph', 'callees'],
      ['codegraph', 'impact'], ['codegraph', 'file'], ['codegraph', 'coedit'], ['codegraph', 'related'],
      ['codegraph', 'affected'], ['codegraph', 'edges'], ['codegraph', 'maps'], ['codegraph', 'clones'],
      ['codegraph', 'crap'],
      ['bot', 'list'], ['skill', 'list'],
    ].filter(([d, v]) => !has(d, v)).map((p) => p.join(' '));
    expect(missing).toEqual([]);
  });
});

describe('CliRegistrySingleSource — what is derived from it', () => {
  it('bin/cockpit.mjs keeps no list of command names of its own', () => {
    const src = readFileSync(ENTRY, 'utf8');
    const routed = [...src.matchAll(/argv\[2\]\s*===\s*'([a-z-]+)'/g)].map((m) => m[1]);
    const domainNames = new Set(reg.DOMAINS.map((d) => d.name));
    expect(routed.filter((n) => domainNames.has(n)), 'routes a registry domain by hand').toEqual([]);
    expect(/knownCommands\s*=\s*new Set\(\[/.test(src), 'hand-kept knownCommands set').toBe(false);
  });

  it('`cockpit --help --json` is the registry: every domain and verb, with the output version', async () => {
    const r = await runCli(['--help', '--json'], { port });
    expect(r.code, r.stderr).toBe(0);
    const doc = JSON.parse(r.stdout);
    expect(doc.version).toBe(reg.OUTPUT_VERSION);
    const shape = (ds: Array<{ name: string; collection: Array<{ verb: string }>; instance: Array<{ verb: string }> }>) =>
      ds.map((d) => ({ name: d.name, collection: d.collection.map((v) => v.verb), instance: d.instance.map((v) => v.verb) }));
    expect(shape(doc.domains)).toEqual(shape(reg.DOMAINS));
  });

  it('`cockpit <domain> --help` names every verb of that domain', async () => {
    const missing: string[] = [];
    for (const d of reg.DOMAINS) {
      const r = await runCli([d.name, '--help'], { port });
      if (r.code !== 0) { missing.push(`${d.name}: exit ${r.code} ${r.stderr.slice(0, 120)}`); continue; }
      for (const v of [...d.collection, ...d.instance]) {
        if (!new RegExp(`\\b${v.verb}\\b`).test(r.stdout)) missing.push(`${d.name} ${v.verb}`);
      }
    }
    expect(missing).toEqual([]);
  }, 120_000);

  it('the commands that run Cockpit itself are routed under the names the help gives', () => {
    const src = readFileSync(ENTRY, 'utf8');
    const service = src.match(/SERVICE_COMMANDS = new Set\(\[([^\]]*)\]/)?.[1] ?? '';
    const routed = [
      ...[...src.matchAll(/process\.argv\[2\] === '([a-z]\w*)'/g)].map((m) => m[1]),
      ...[...service.matchAll(/'(\w+)'/g)].map((m) => m[1]),
    ];
    const listed = reg.LOCAL_COMMANDS.map((c) => c.name);
    expect([...new Set(routed)].sort()).toEqual([...listed].sort());
    const domains = new Set(reg.DOMAINS.map((d) => d.name));
    expect(listed.filter((name) => domains.has(name))).toEqual([]);
  });

  it('`cockpit guide --full` names every domain and verb', async () => {
    const r = await runCli(['guide', '--full'], { port });
    expect(r.code, r.stderr).toBe(0);
    const missing = probesOf(reg)
      .filter((ex) => !r.stdout.includes(`${ex.domain} `) || !new RegExp(`\\b${ex.verb.verb}\\b`).test(r.stdout))
      .map((ex) => `${ex.domain} ${ex.verb.verb}`);
    expect(missing).toEqual([]);
  });
});
