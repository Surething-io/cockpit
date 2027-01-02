/**
 * Shared harness for the CLI constraints (PDR-0004 / ADR-0005).
 *
 * Runs the real entry point (`bin/cockpit.mjs`) the way an external agent would:
 * an environment with no COCKPIT_* routing, a throwaway COCKPIT_HOME whose
 * server.json points at a stub server, so nothing here can reach (or start) a
 * real Cockpit instance.
 */
import { spawn } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

export const ROOT = join(__dirname, '..');
export const ENTRY = join(ROOT, 'bin/cockpit.mjs');
export const REGISTRY_PATH = join(ROOT, 'bin/cli/registry.mjs');
export const CLIENT_PATH = join(ROOT, 'bin/cli/client.mjs');

/** Printed by every write command: the stub hands it out as the board link. */
export const PROBE_LINK = 'http://localhost:1/__probe_link__';
export const PROBE_SESSION_ID = '00000000-0000-4000-8000-000000000000';

export interface Verb {
  verb: string;
  summary: string;
  endpoint?: { method: string; path: string };
  writes: boolean;
  /** A write to the web page it drives: not on the activity ledger (registry `recorded`). */
  page?: boolean;
  /** Set on writes that are more than an undoable change. */
  tier?: string;
  probe: string[];
}
export interface Domain {
  name: string;
  summary: string;
  idPattern: RegExp | null;
  handler?: string;
  /** The verb a bare argument means (`cockpit secret "<prompt>"` = `secret ask`). */
  bareVerb?: string;
  runsBare?: boolean;
  collection: Verb[];
  instance: Verb[];
}
export interface Registry {
  OUTPUT_VERSION: number;
  DOMAINS: Domain[];
  LOCAL_COMMANDS: { name: string; summary: string }[];
  /** Whether a verb's runs go on the activity ledger and print a board link. */
  recorded(verb: Verb): boolean;
  TIERS: [string, string][];
  tierOf(verb: Verb): string;
  GLOBAL_OPTIONS: { flag: string; summary: string }[];
}

export async function loadRegistry(): Promise<Registry> {
  try {
    return (await import(pathToFileURL(REGISTRY_PATH).href)) as Registry;
  } catch (e) {
    throw new Error(`bin/cli/registry.mjs could not be loaded (ADR-0005): ${(e as Error).message}`);
  }
}

/** One verb's entry in bin/cli/help/<domain>.mjs. */
export interface VerbHelp {
  args?: string;
  about?: string[];
  flags?: [string, string][];
  output?: string;
  examples?: string[];
  exit?: string;
}
export interface DomainHelp {
  verbs: Record<string, VerbHelp>;
  notes?: string[];
  exit?: string;
  /** Flags some verb reads that its help leaves out, each with why. */
  alsoAccepted?: [string, string?][];
}

/** Every domain's help data, by domain name; a domain whose module fails to load is left out. */
export async function loadHelp(reg: Registry): Promise<Record<string, DomainHelp>> {
  const out: Record<string, DomainHelp> = {};
  for (const d of reg.DOMAINS) {
    try {
      out[d.name] = (await import(pathToFileURL(join(ROOT, 'bin/cli/help', `${d.name}.mjs`)).href)) as DomainHelp;
    } catch { /* the caller reports a missing module */ }
  }
  return out;
}

/** `--flag` names (without dashes) written in a piece of help text, as whole tokens. */
export const flagsIn = (text: string): string[] =>
  [...text.matchAll(/(?:^|[\s[(|,])--([a-z][a-z0-9-]*)/g)].map((m) => m[1]);

/** The flags one verb's help documents: its args line and its flag rows (not its prose). */
export function verbFlags(v: VerbHelp | undefined): Set<string> {
  const out = new Set<string>(flagsIn(v?.args ?? ''));
  for (const [flag, desc] of v?.flags ?? []) for (const f of flagsIn(`${flag} ${desc}`)) out.add(f);
  return out;
}

/** Flags every command accepts: the registry's global options plus --help / -h. */
export function globalFlags(reg: Registry): Set<string> {
  return new Set(['help', 'h', ...reg.GLOBAL_OPTIONS.flatMap((o) => flagsIn(o.flag))]);
}

/** Shell words of one command, up to where the command ends; quoted words come back as `'…'`. */
export function commandWords(rest: string): string[] {
  const end = rest.search(/\s(\||;|&&|#)|`|\)\s*$/);
  const cmd = end === -1 ? rest : rest.slice(0, end);
  return [...cmd.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map((m) => m[0]);
}

/** A CLI command written in a text: a skill, a docs page. */
export interface Call { where: string; domain: string; argv: string[] }

const isWord = (w: string) => /^[a-z][a-z_-]*$/.test(w);

/** What is wrong with one call, or [] — and whether it named a verb (`checked`). */
export function problemsOf(c: Call, reg: Registry, help: Record<string, DomainHelp>): { problems: string[]; checked: boolean } {
  if (reg.LOCAL_COMMANDS.some((x) => x.name === c.domain)) return { problems: [], checked: false };
  const d = reg.DOMAINS.find((x) => x.name === c.domain);
  if (!d) return { problems: [`${c.where}: no domain "${c.domain}"`], checked: false };
  const positional = c.argv.filter((w) => !w.startsWith('-'));
  const verbs = [...d.collection, ...d.instance].map((v) => v.verb);
  const verb = verbs.find((v) => positional.slice(0, 2).includes(v)) ?? (positional.length ? d.bareVerb : undefined);
  if (!verb) {
    const first = positional[0];
    // A bare `cockpit session` in prose names the domain, not a call.
    return { problems: first && isWord(first) ? [`${c.where}: ${c.domain} has no verb "${first}"`] : [], checked: false };
  }
  const documented = verbFlags(help[d.name]?.verbs[verb]);
  const globals = globalFlags(reg);
  const problems = c.argv
    .map((w) => w.match(/^--([a-z][a-z0-9-]*)/)?.[1])
    .filter((f): f is string => !!f && !globals.has(f) && !documented.has(f))
    .map((f) => `${c.where}: \`${c.domain} ${verb}\` has no --${f} (see ${c.domain} ${verb} --help)`);
  return { problems, checked: true };
}

export interface Probe {
  domain: string;
  scope: 'collection' | 'instance';
  verb: Verb;
  /** argv after `cockpit`. */
  argv: string[];
}

export function probesOf(reg: Registry): Probe[] {
  const out: Probe[] = [];
  for (const d of reg.DOMAINS) {
    for (const scope of ['collection', 'instance'] as const) {
      for (const v of d[scope]) out.push({ domain: d.name, scope, verb: v, argv: [d.name, ...v.probe] });
    }
  }
  return out;
}

export interface Hit {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** `contentType` other than JSON sends `body` as-is (a string), like Next's own 404 page. */
export type Responder = (hit: Hit) => { status?: number; body: unknown; contentType?: string } | undefined;

/**
 * One response shape every client can read: the empty collections each list
 * command looks for, a finished session, a snapshot hash, a secret value, and
 * the link a write command must print.
 */
export const GENERIC_BODY = {
  ok: true,
  data: [],
  files: [],
  symbols: [],
  literals: [],
  results: [],
  tasks: [],
  bots: [],
  items: [],
  projects: [],
  sessions: [],
  skills: [],
  tabs: [],
  callers: [],
  callees: [],
  nodes: [],
  history: [],
  messages: [],
  calls: [],
  comments: [],
  entries: [],
  uncommitted: [],
  testFiles: [],
  byInput: [],
  unresolved: [],
  stats: { visited: 0, bfsMs: 0, truncated: false },
  // A found symbol with no relations: `target: null` is the server's "no such
  // symbol", which codegraph lookups rightly answer with exit 2.
  target: { filePath: 'probe.ts', qualifiedName: 'probe', name: 'probe', kind: 'function', startLine: 1, endLine: 1, declLine: 1 },
  sessionId: PROBE_SESSION_ID,
  cwd: '/tmp',
  engine: 'claude',
  status: 'done',
  lastReply: '',
  lastReplyTruncated: false,
  hash: '0'.repeat(40),
  value: 'probe-secret',
  link: PROBE_LINK,
};

/**
 * Endpoints whose answer is one object rather than the generic collection
 * shape — as the real server answers them.
 */
export const SHAPED_BODIES: Record<string, unknown> = {
  '/api/ask': { value: 'yes', outcome: 'submitted' },
  '/api/terminal/aliases': { aliases: { gs: 'git status' }, success: true, link: PROBE_LINK },
  '/api/browser/health': {
    ok: true,
    data: { found: true, kind: 'tab', ws: 'open', extension: 'connected', pendingCommands: 0, lastSuccessMs: null },
  },
  '/api/browser/open': {
    ok: true,
    data: { kind: 'tab', shortId: 'abcd', url: 'http://localhost:1/probe', registered: true, link: PROBE_LINK },
  },
};

const cleanups: Array<() => void> = [];
export function cleanupAll(): void {
  while (cleanups.length) cleanups.pop()!();
}

export async function startStub(respond?: Responder): Promise<{ port: number; hits: Hit[] }> {
  const hits: Hit[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const hit: Hit = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      // /api/version is only the entry point's "is a server running" probe, not a command's request.
      if (!hit.url.startsWith('/api/version')) hits.push(hit);
      const r = respond?.(hit) ?? { status: 200, body: SHAPED_BODIES[hit.url.split('?')[0]] ?? GENERIC_BODY };
      res.statusCode = r.status ?? 200;
      const type = r.contentType ?? 'application/json';
      res.setHeader('Content-Type', type);
      res.end(type.includes('json') ? JSON.stringify(r.body) : String(r.body));
    });
  });
  cleanups.push(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, hits };
}

/** Real route handlers behind a port, keyed `METHOD /path`, for running the CLI against them. */
export async function serveRoutes(routes: Record<string, unknown>): Promise<number> {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const route = routes[`${req.method} ${(req.url ?? '').split('?')[0]}`] as ((r: Request) => Promise<Response>) | undefined;
    const answer = route ? await route(new Request(`http://x${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body ? { body } : {}) })) : new Response('{}');
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(await answer.text());
  });
  cleanups.push(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** A COCKPIT_HOME whose server.json names the stub. */
export function homeFor(port: number): string {
  const home = mkdtempSync(join(tmpdir(), 'cockpit-cli-constraint-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'server.json'), JSON.stringify({ pid: process.pid, port }));
  return home;
}

/** The environment of a plain terminal: nothing Cockpit would have set. */
export function callerEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('COCKPIT_') || k === 'PORT') continue;
    env[k] = v;
  }
  return { ...env, ...extra } as NodeJS.ProcessEnv;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /**
   * bin/cockpit.mjs read the first word as a project directory instead of a
   * command (it then creates that directory and opens or starts a server).
   */
  fellThrough: boolean;
}

export async function runCli(
  argv: string[],
  opts: { port: number; env?: Record<string, string>; nodeArgs?: string[]; timeoutMs?: number; cwd?: string },
): Promise<RunResult> {
  const home = homeFor(opts.port);
  // Guard rails for an argv bin/cockpit.mjs does not know (it would treat it as
  // a project path): run inside the throwaway home so a created directory lands
  // there, point its "is a server running" probe (PORT) at the stub so it never
  // starts or opens a real instance, and never open a browser.
  const child = spawn(process.execPath, [...(opts.nodeArgs ?? []), ENTRY, ...argv], {
    cwd: opts.cwd ?? home,
    env: callerEnv({ COCKPIT_HOME: home, PORT: String(opts.port), COCKPIT_NO_OPEN: '1', ...(opts.env ?? {}) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(null); }, opts.timeoutMs ?? 10_000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (c) => { clearTimeout(timer); resolve(c); });
  });
  const fellThrough = /Cockpit is already running|^Created \//m.test(stdout);
  return { code, stdout, stderr, fellThrough };
}
