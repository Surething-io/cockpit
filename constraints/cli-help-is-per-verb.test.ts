/**
 * Constraint: CliHelpIsPerVerb (invariant, L3) — PDR-0004 / ADR-0005.
 *
 * `cockpit <domain> [<id>] <verb> --help` explains that verb and nothing else;
 * `cockpit <domain> --help` lists the verbs. Both are rendered by one renderer
 * (bin/cli/help.mjs) from per-verb data in bin/cli/help/<domain>.mjs, and that
 * data must match the code:
 *   ① every registry verb has an entry (args + output) and no entry is orphaned;
 *   ② verb help is short, starts with its usage line and is not the domain help;
 *   ③ domain help stays an index: about one line per verb;
 *   ④ every flag the help documents is read somewhere in the domain's code;
 *   ⑤ every flag the domain module reads is documented.
 *   ⑥ a fact help states that the server owns (the delegation engines) is the
 *     server's list, not a copy.
 *
 * Why: each module hand-wrote its help. `cockpit browser <id> click --help`
 * printed all 290 lines of the browser manual, codegraph's forwarded analyses
 * fell back to a 75-line overview, bot/skill had one line with no output or
 * exit codes, and codegraph documented a `--max-files` no endpoint reads. An
 * agent pays for every line it reads and trusts every flag it is shown.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROOT, cleanupAll, probesOf, globalFlags, loadHelp, loadRegistry, runCli, startStub, verbFlags,
  type DomainHelp, type Registry,
} from './cliHarness';

const MAX_VERB_LINES = 30;

/**
 * Flags a module reads on purpose without documenting them, each with why.
 * Keep this short: a flag worth reading is usually worth a line of help.
 */
const UNDOCUMENTED: Record<string, Record<string, string>> = {
  session: { 'poll-ms': 'test hook: the constraints shorten the wait loop' },
  codegraph: { 'exclude-tests': 'the default; still accepted from older scripts' },
};

let reg: Registry;
let help: Record<string, DomainHelp> = {};
let GLOBAL_FLAGS: Set<string>;
beforeAll(async () => {
  reg = await loadRegistry();
  help = await loadHelp(reg); // a domain left out is reported by ①
  GLOBAL_FLAGS = globalFlags(reg);
});
afterAll(cleanupAll);

const verbsOf = (d: Registry['DOMAINS'][number]) => [...d.collection, ...d.instance].map((v) => v.verb);
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function read(path: string): string {
  try { return readFileSync(join(ROOT, path), 'utf8'); } catch { return ''; }
}
function readDir(dir: string, keep: (f: string) => boolean): string {
  return readdirSync(join(ROOT, dir)).filter(keep).map((f) => read(join(dir, f))).join('\n');
}

/** Where a domain's flags are read: its module, the shared client, and whatever it forwards to. */
function sourcesOf(domain: string, handler: string): string {
  const parts = [read(join('bin', handler)), readDir('bin/cli', (f) => f.endsWith('.mjs'))];
  if (domain === 'browser') {
    parts.push(readDir('chrome-extension', (f) => f.endsWith('.js')));
  }
  if (domain === 'codegraph') {
    parts.push(readDir('packages/feature/explorer/src/server/api/projectGraph', (f) => f.endsWith('.ts') && !f.includes('.test.')));
    parts.push(readDir('packages/feature/explorer/src/server/codeMap/projectGraph', (f) => f.endsWith('.ts') && !f.includes('.test.')));
  }
  return parts.join('\n');
}

function documentedFlags(h: DomainHelp): Set<string> {
  const out = new Set<string>();
  for (const v of Object.values(h.verbs ?? {})) for (const f of verbFlags(v)) out.add(f);
  return out;
}

describe('CliHelpIsPerVerb', () => {
  it('① every registry verb has help data (args + output), and nothing else does', () => {
    const problems: string[] = [];
    for (const d of reg.DOMAINS) {
      const h = help[d.name];
      if (!h?.verbs) { problems.push(`${d.name}: no bin/cli/help/${d.name}.mjs exporting verbs`); continue; }
      const want = verbsOf(d);
      for (const verb of want) {
        const e = h.verbs[verb];
        if (!e) problems.push(`${d.name} ${verb}: no help entry`);
        else if (typeof e.args !== 'string' || typeof e.output !== 'string') problems.push(`${d.name} ${verb}: help needs args and output`);
      }
      for (const verb of Object.keys(h.verbs)) if (!want.includes(verb)) problems.push(`${d.name} ${verb}: help for a verb the registry does not have`);
    }
    expect(problems).toEqual([]);
  });

  it('② `<verb> --help` is that verb\'s help: short, usage first, not the domain help', async () => {
    const { port } = await startStub();
    const domainHelp: Record<string, string> = {};
    for (const d of reg.DOMAINS) domainHelp[d.name] = (await runCli([d.name, '--help'], { port, env: {} })).stdout;
    const problems: string[] = [];
    for (const ex of probesOf(reg)) {
      const argv = [...ex.argv, '--help'];
      const r = await runCli(argv, { port, env: {} });
      const where = `cockpit ${argv.join(' ')}`;
      const lines = r.stdout.trimEnd().split('\n');
      if (r.code !== 0) problems.push(`${where}: exit ${r.code}`);
      if (!lines[0].startsWith(`Usage: cockpit ${ex.domain} `)) problems.push(`${where}: first line is not its usage: ${lines[0]}`);
      if (!lines[0].includes(` ${ex.verb.verb}`)) problems.push(`${where}: usage does not name the verb`);
      if (lines.length > MAX_VERB_LINES) problems.push(`${where}: ${lines.length} lines (max ${MAX_VERB_LINES})`);
      if (r.stdout === domainHelp[ex.domain]) problems.push(`${where}: printed the domain help`);
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('② also when the id is a placeholder or malformed: `session <id> wait --help` explains wait', async () => {
    const { port } = await startStub();
    const problems: string[] = [];
    for (const d of reg.DOMAINS) {
      for (const v of d.instance) {
        const argv = [d.name, '<id>', v.verb, '--help'];
        const first = (await runCli(argv, { port, env: {} })).stdout.split('\n')[0];
        if (!first.startsWith(`Usage: cockpit ${d.name} <id> ${v.verb}`)) problems.push(`cockpit ${argv.join(' ')}: ${first}`);
      }
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('③ `<domain> --help` is an index: about one line per verb', async () => {
    const { port } = await startStub();
    const problems: string[] = [];
    for (const d of reg.DOMAINS) {
      const r = await runCli([d.name, '--help'], { port, env: {} });
      const lines = r.stdout.trimEnd().split('\n').length;
      const max = verbsOf(d).length + 30;
      if (lines > max) problems.push(`cockpit ${d.name} --help: ${lines} lines (max ${max})`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it('④ every documented flag is read somewhere in the domain\'s code', () => {
    const problems: string[] = [];
    for (const d of reg.DOMAINS) {
      if (!help[d.name] || !d.handler) continue;
      const src = sourcesOf(d.name, d.handler);
      for (const f of documentedFlags(help[d.name])) {
        if (GLOBAL_FLAGS.has(f)) continue;
        const found = src.includes(`--${f}`) || new RegExp(`['"\`.]${camel(f)}\\b|\\b${camel(f)}\\s*[:=(]`).test(src);
        if (!found) problems.push(`${d.name}: --${f} is documented but nothing reads it`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('⑤ every flag a domain module reads is documented', () => {
    const problems: string[] = [];
    for (const d of reg.DOMAINS) {
      if (!help[d.name] || !d.handler) continue;
      const src = read(join('bin', d.handler));
      const read_ = new Set<string>([
        ...[...src.matchAll(/['"`]--([a-z][a-z0-9-]*)['"`]/g)].map((m) => m[1]),
        ...[...src.matchAll(/\bflags\.([a-zA-Z]+)/g)].map((m) => kebab(m[1])),
        ...[...src.matchAll(/\bflags\['([a-z-]+)'\]/g)].map((m) => m[1]),
      ]);
      const documented = documentedFlags(help[d.name]);
      const allowed = UNDOCUMENTED[d.name] ?? {};
      for (const f of read_) {
        if (GLOBAL_FLAGS.has(f) || f.length === 1 || documented.has(f) || allowed[f]) continue;
        problems.push(`${d.name}: ${d.handler} reads --${f}, which no help documents`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('⑥ the engines session help names are the ones delegate accepts', async () => {
    const { DELEGATION_ENGINES } = await import('../packages/feature/agent/src/effect/delegationLive');
    const { ENGINES } = (await import(pathToFileURL(join(ROOT, 'bin/cli/help/session.mjs')).href)) as { ENGINES: string[] };
    expect([...ENGINES].sort()).toEqual([...DELEGATION_ENGINES].sort());
  });
});
