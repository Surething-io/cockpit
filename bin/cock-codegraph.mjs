#!/usr/bin/env node
/**
 * cockpit codegraph — unified CLI for /api/projectGraph/* endpoints.
 *
 * Usage:
 *   cockpit codegraph                         List subcommands
 *   cockpit codegraph <sub> --help            Per-subcommand help
 *   cockpit codegraph <sub> ... [--json]      All subcommands accept --json
 *
 * Each subcommand is one HTTP endpoint; the CLI is a thin shim that shares
 * the running server's live CodeIndex (no per-invocation parse). The verbs are
 * the registry's (bin/cli/registry.mjs); the directory analyses marked
 * `forwards` there pass their flags to the endpoint as given (cmdForward).
 * contracts.test.ts holds every agent-facing endpoint to a registry verb.
 *
 * Exit codes:
 *   0  output produced
 *   1  empty result (e.g. no callers; lets shell pipelines short-circuit)
 *   2  argument / usage / 4xx server error
 *   3  Cockpit server not reachable on COCKPIT_PORT (default 3457)
 */
import { argv, exit, stderr, stdin, stdout } from 'node:process';
import { readFileSync } from 'node:fs';
import { cockpitFetch, exitCodeForStatus, logicalCwd, projectDir, serverBase } from './cli/client.mjs';
import { findDomain } from './cli/registry.mjs';
import { domainHelp, verbHelp } from './cli/help.mjs';
import { nextCommand } from './cli/list.mjs';

// Requests go through the CLI's one client (bin/cli/client.mjs): loopback to
// the co-located server, caller header, auto-start.
const BASE = serverBase();

const VERBS = findDomain('codegraph').collection;

const sub = argv[2];

if (!sub || sub === '-h' || sub === '--help') {
  printTopHelp();
  await writeOutput();
  exit(0);
}

if (!VERBS.some((v) => v.verb === sub)) {
  stderr.write(`cockpit codegraph: unknown subcommand "${sub}"\n`);
  stderr.write(`Available: ${VERBS.map((v) => v.verb).join(', ')}\n`);
  exit(2);
}

// Per-subcommand args are everything after the subcommand name.
const subArgs = argv.slice(3);

// Common flag: --json / --help.
const wantJson = subArgs.includes('--json');
/** Set when the server says its index does not cover every source file: then an
 *  absence (a name not found, no callers) is "not seen", never "does not exist". */
let indexIncomplete = false;
const wantHelp = subArgs.includes('--help') || subArgs.includes('-h');

if (wantHelp) {
  printSubHelp(sub);
  await writeOutput();
  exit(0);
}

// Dispatch.
try {
  switch (sub) {
    case 'search':   await cmdSearch(); break;
    case 'symbols':  await cmdSymbols(); break;
    case 'callers':  await cmdCallers(); break;
    case 'callees':  await cmdCallees(); break;
    case 'impact':   await cmdImpact(); break;
    case 'file':     await cmdFile(); break;
    case 'coedit':   await cmdCoedit(); break;
    case 'related':  await cmdRelated(); break;
    case 'affected': await cmdAffected(); break;
    default:         await cmdForward(sub); break;
  }
} catch (err) {
  stderr.write(`codegraph ${sub}: ${err?.message || err}\n`);
  exit(2);
}

// ============================================================================
// HTTP helpers
// ============================================================================

function noteIndexCoverage(resp) {
  if (indexIncomplete || resp.headers.get('X-Code-Index-Incomplete') !== '1') return;
  indexIncomplete = true;
  stderr.write('# incomplete: the index does not cover every source file — an absence is not proof\n');
}

async function get(path, params) {
  const url = new URL(`${BASE}${path}`);
  url.searchParams.set('cwd', logicalCwd());
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      for (const item of v) url.searchParams.append(k, String(item));
    } else {
      url.searchParams.set(k, String(v));
    }
  }
  let resp;
  try {
    resp = await cockpitFetch(url.pathname + url.search);
  } catch (err) {
    stderr.write(
      `codegraph: cannot reach Cockpit at ${BASE}\n` +
        `        (${err?.code ?? err?.name ?? 'fetch failed'})\n` +
        `        Start it with: cockpit\n`,
    );
    exit(3);
  }
  if (!resp.ok) {
    const text = await resp.text();
    stderr.write(`codegraph: server returned ${resp.status}\n${text}\n`);
    exit(exitCodeForStatus(resp.status));
  }
  noteIndexCoverage(resp);
  return resp;
}

async function post(path, body) {
  let resp;
  try {
    resp = await cockpitFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    stderr.write(
      `codegraph: cannot reach Cockpit at ${BASE}\n` +
        `        (${err?.code ?? err?.name ?? 'fetch failed'})\n` +
        `        Start it with: cockpit\n`,
    );
    exit(3);
  }
  if (!resp.ok) {
    const text = await resp.text();
    stderr.write(`codegraph: server returned ${resp.status}\n${text}\n`);
    exit(exitCodeForStatus(resp.status));
  }
  noteIndexCoverage(resp);
  return resp;
}

// ============================================================================
// Tiny arg parser — pulls --flag values without depending on yargs etc.
// ============================================================================

function getFlag(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('-')) return undefined;
  return v;
}

function getInt(args, name) {
  const v = getFlag(args, name);
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) {
    stderr.write(`${name} requires a number, got "${v}"\n`);
    exit(2);
  }
  return n;
}

function positional(args) {
  return args.filter((a, i) => {
    if (a.startsWith('-')) return false;
    const prev = args[i - 1];
    // Skip values that follow a known flag-with-value.
    const flagsWithValue = new Set([
      '--file', '--depth', '--top', '--limit', '--commits',
      '--filter', '--include', '--path',
      '--test', '--not-test',
    ]);
    if (prev && flagsWithValue.has(prev)) return false;
    return true;
  });
}

// Test files: one policy on the server (testScope.ts). Tests are left out by
// default; --include-tests keeps them, --test / --not-test reclassify paths,
// --explain-tests lists what was left out. --exclude-tests is the default and
// stays accepted for older scripts.
// A function, not a const: dispatch runs above this point in module order (TDZ).
function testValueFlag(flag) {
  return flag === '--test' ? 'test' : flag === '--not-test' ? 'notTest' : undefined;
}

/** Read test flags from args into params; returns true when `flag` was one (value consumed via `next`). */
function readTestFlag(params, flag, next) {
  if (flag === '--include-tests') { params.excludeTests = 'false'; return true; }
  if (flag === '--exclude-tests') return true;
  if (flag === '--explain-tests') { params.explainTests = 'true'; return true; }
  const key = testValueFlag(flag);
  if (!key) return false;
  const value = next();
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a glob`);
  (params[key] ??= []).push(value);
  return true;
}

function testParamsFrom(args) {
  const params = {};
  for (let i = 0; i < args.length; i++) readTestFlag(params, args[i], () => args[++i]);
  return params;
}

/** Progressive disclosure on stderr: a count, then the paths when asked for.
 *  Awaited, because callers may exit() right after and a piped stderr under
 *  back-pressure would otherwise lose the tail of a long --explain-tests list. */
function reportFilteredTests(data) {
  const f = data?.filtered;
  if (!f?.tests) return Promise.resolve();
  const lines = [`# tests left out: ${f.tests} (--include-tests keeps them, --explain-tests lists them, --not-test GLOB reclassifies)`,
    ...(f.testFiles ?? []).map((t) => `# test\t${t.filePath}\t${t.rule}`)];
  return new Promise((resolve, reject) => {
    stderr.write(lines.join('\n') + '\n', (error) => (error ? reject(error) : resolve()));
  });
}

async function readStdinLines() {
  let buf = '';
  stdin.setEncoding('utf8');
  for await (const chunk of stdin) buf += chunk;
  return buf.split('\n').map((s) => s.trim()).filter(Boolean);
}

function writeOutput(text = '') {
  return new Promise((resolve, reject) => {
    stdout.write(text, error => error ? reject(error) : resolve());
  });
}

async function emitJson(obj) {
  await writeOutput(JSON.stringify(obj, null, 2) + '\n');
}

/** The list summary (bin/cli/list.mjs contract): one `# ` line on stderr, written
 *  before the rows (cut output keeps its head) and awaited so it lands first. */
function note(line) {
  return new Promise((resolve) => stderr.write(`# ${line}\n`, () => resolve()));
}

/** The one exit rule for a lookup, whatever the format (PDR-0004): 0 when it
 *  found something, 1 when it found nothing. `--json` changes what is printed,
 *  never this (constraints/cli-exit-code-ignores-format.test.ts). */
function exitFound(n) {
  exit(n > 0 ? 0 : 1);
}

/** A complete lookup as a list document: how many, and that nothing is left to page.
 *  (`truncated` stays the server's own — impact's traversal bound.) */
function counted(data, items) {
  const n = Array.isArray(items) ? items.length : 0;
  return { ...data, total: n, offset: 0, truncated: !!data.truncated, next: null };
}

// Function declarations, not consts: the dispatch at the top runs before this
// line is reached.
function plural(n, one, many = `${one}s`) { return `${n} ${n === 1 ? one : many}`; }

// ============================================================================
// directory analyses — flags forwarded as given (registry `forwards`)
// ============================================================================

/** --min-lines → minLines */
function camel(flag) {
  return flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

async function cmdForward(name) {
  const params = {};
  const add = (key, value) => {
    if (params[key] === undefined) params[key] = value;
    else params[key] = [].concat(params[key], value);
  };
  for (let i = 0; i < subArgs.length; i++) {
    const a = subArgs[i];
    if (a === '--json') continue;
    if (readTestFlag(params, a, () => subArgs[++i])) continue;
    if (!a.startsWith('--')) {
      if (params.path === undefined) { params.path = a; continue; }
      throw new Error(`unexpected argument "${a}" (one directory, or --path)`);
    }
    const key = camel(a.slice(2));
    const next = subArgs[i + 1];
    // A flag without a value is a boolean switch: --reach → reach=true.
    if (next === undefined || next.startsWith('--')) { add(key, 'true'); continue; }
    i++;
    if (key === 'cwd') { params.cwd = projectDir(next); continue; }
    if (next.startsWith('@')) {
      try { add(key, readFileSync(next.slice(1), 'utf8')); } catch { throw new Error(`${a}: cannot read ${next.slice(1)}`); }
    } else {
      add(key, next);
    }
  }
  const resp = await get(`/api/projectGraph/${name}`, params);
  const text = await resp.text();
  let doc = null;
  try { doc = JSON.parse(text); } catch { /* not a document: pass it through */ }
  const items = doc && pagedDoc(name) ? doc[pagedDoc(name).key] : undefined;
  if (!Array.isArray(items) || typeof doc.total !== 'number') {
    await writeOutput(text.endsWith('\n') ? text : `${text}\n`);
    exit(0);
  }
  // The document stays what the cg skill reads; it gains `next`, and stderr says
  // how much of the whole it is.
  const offset = doc.offset ?? 0;
  const end = offset + items.length;
  const next = doc.truncated ? { offset: end, command: nextCommand(end, { json: wantJson }) } : null;
  const noun = pagedDoc(name).noun;
  await note(doc.truncated || offset
    ? `${items.length ? `${offset + 1}-${end}` : 'none'} of ${plural(doc.total, noun)}${next ? ` — rest: ${nextCommand(end)}` : ' (end)'}`
    : plural(doc.total, noun));
  await writeOutput(`${JSON.stringify({ ...doc, next })}\n`);
  exit(0);
}

/** Forwarded documents that are one ranked list the server pages (limit/offset). */
function pagedDoc(name) {
  return { clones: { key: 'groups', noun: 'clone group' }, crap: { key: 'functions', noun: 'function' } }[name];
}

// ============================================================================
// search
// ============================================================================

async function cmdSearch() {
  const pos = positional(subArgs);
  const q = pos[0];
  const limit = getInt(subArgs, '--limit') ?? 50;
  // v1.0.216+: opt-in flag to also surface identifier-shaped string literals
  // (tool names / event names / config keys / route paths) that only exist
  // in source as strings, never as identifiers.
  const includeLiterals = subArgs.includes('--include-literals');
  if (!q) {
    stderr.write('codegraph search: missing <query>\n');
    exit(2);
  }
  const params = { q, limit };
  const path = getFlag(subArgs, '--path');
  if (subArgs.includes('--path') && !path) throw new Error('--path requires a value');
  if (path) params.path = path;
  Object.assign(params, testParamsFrom(subArgs));
  if (includeLiterals) params.includeLiterals = 'true';
  const offset = getInt(subArgs, '--offset') ?? 0;
  if (offset) params.offset = offset;
  const resp = await get('/api/projectGraph/search', params);
  const data = await resp.json();
  await reportFilteredTests(data);

  const files = data.files || [];
  const syms = data.symbols || [];
  const literals = data.literals || [];
  // Each category is its own ranked list; one offset pages all of them.
  const from = data.offset ?? offset;
  const cats = [['file', files], ['symbol', syms], ...(includeLiterals ? [['literal', literals]] : [])]
    .map(([noun, list]) => ({ noun, shown: list.length, total: data.totals?.[`${noun}s`] ?? from + list.length }));
  const cut = cats.filter((c) => from + c.shown < c.total);
  const truncated = cut.length > 0;
  // A cut category returned a full page — the server's page size, which may be
  // less than --limit asked for (it clamps).
  const end = from + Math.max(0, ...cut.map((c) => c.shown));
  const next = truncated ? { offset: end, command: nextCommand(end, { json: true }) } : null;
  if (wantJson) {
    const total = cats.reduce((sum, c) => sum + c.total, 0);
    await emitJson({ ...data, total, offset: from, truncated, next });
  } else {
    const part = (c) => (from + c.shown < c.total || from
      ? `${c.shown ? `${from + 1}-${from + c.shown}` : 'none'} of ${plural(c.total, c.noun)}`
      : plural(c.total, c.noun));
    await note(`${cats.map(part).join(' · ')}${truncated ? ` — rest: ${nextCommand(end)}` : ''}`);
    for (const f of files) {
      stdout.write(`file\t${f.target?.filePath ?? f.label}\n`);
    }
    for (const s of syms) {
      const t = s.target;
      stdout.write(`sym \t${t.filePath}:${t.declLine ?? t.startLine}\t${t.kind}\t${t.qualifiedName}\n`);
    }
    for (const hit of literals) stdout.write(`literal\t${hit.filePath}:${hit.line}\t${hit.value}\n`);
    await writeOutput();
  }
  exitFound(files.length + syms.length + literals.length);

}

// ============================================================================
// symbols — one request for all matching symbols in the current revision
// ============================================================================

async function cmdSymbols() {
  const params = { kind: [], exclude: [] };
  for (let i = 0; i < subArgs.length; i++) {
    const flag = subArgs[i];
    if (flag === '--json') continue;
    if (readTestFlag(params, flag, () => subArgs[++i])) continue;
    if (flag === '--include-synthetic') { params.includeSynthetic = 'true'; continue; }
    if (flag === '--summary') { params.format = 'summary'; continue; }
    if (!['--path', '--kind', '--exclude'].includes(flag)) {
      throw new Error(`unknown symbols option "${flag}"`);
    }
    const value = subArgs[++i];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    if (flag === '--path') params.path = value;
    else if (flag === '--kind') params.kind.push(value);
    else params.exclude.push(value);
  }
  const resp = await get('/api/projectGraph/symbols', params);
  const data = await resp.json();
  await reportFilteredTests(data);
  if (wantJson) {
    await emitJson(params.format === 'summary' ? data : counted(data, data.symbols));
    exitFound(params.format === 'summary' ? data.total : data.symbols.length);
  }
  if (params.format === 'summary') {
    stdout.write(`total\t${data.total}\tfiles\t${data.files}\n`);
    for (const row of data.byDirectory) {
      const kinds = Object.entries(row.byKind).map(([kind, count]) => `${kind}=${count}`).join(',');
      stdout.write(`${row.path}\t${row.total}\t${row.files}\t${kinds}\n`);
    }
    await writeOutput();
    exitFound(data.total);
  }
  await note(plural(data.symbols.length, 'symbol'));
  for (const s of data.symbols) {
    stdout.write(`${s.filePath}:${s.startLine}-${s.endLine}\t${s.kind}\t${s.qualifiedName}\n`);
  }
  await writeOutput();
  exitFound(data.symbols.length);
}

// ============================================================================
// callers / callees (shared shape)
// ============================================================================

async function cmdCallers() { await runCallSide('callers'); }
async function cmdCallees() { await runCallSide('callees'); }

/** Relations only mean something for one symbol the index found: an ambiguous
 *  name (several files) or an unknown one (target: null) stops here with exit 2,
 *  so "no callers" is never what an unknown name looks like. On an incomplete
 *  index an unknown name is "not seen", not "no such symbol". */
async function requireOneTarget(data) {
  const qname = positional(subArgs)[0];
  if (data.ambiguousIn?.length) {
    stderr.write(`# ambiguousIn: ${data.ambiguousIn.join(', ')} — pass --file to disambiguate; no relations computed\n`);
  } else if (data.target === null) {
    const where = getFlag(subArgs, '--file') ? ' in that file' : '';
    const what = indexIncomplete ? `not in the index${where}, which is incomplete — it may still exist` : `no symbol of that name${where}`;
    stderr.write(`# not found: ${qname} — ${what}; find it with: codegraph search ${qname.split('>').pop()}\n`);
  } else {
    return;
  }
  if (wantJson) await emitJson(data);
  exit(2);
}

async function runCallSide(kind) {
  const pos = positional(subArgs);
  const qname = pos[0];
  const filePath = getFlag(subArgs, '--file');
  if (!qname) {
    stderr.write(`codegraph ${kind}: missing <qname>\n`);
    exit(2);
  }
  const resp = await get(`/api/projectGraph/${kind}`, { qname, filePath });
  const data = await resp.json();
  await requireOneTarget(data);
  if (wantJson) { await emitJson(counted(data, data[kind])); exitFound(data[kind]?.length ?? 0); }

  const list = data[kind] || [];
  await note(plural(list.length, kind.slice(0, -1)));
  for (const item of list) {
    const node = item.caller || item.callee;
    const lines = (item.callLines || []).join(',');
    stdout.write(`${node.filePath}:${node.declLine ?? node.startLine}\t${node.qualifiedName}\t[${lines}]\n`);
  }
  await writeOutput();
  exitFound(list.length);
}

// ============================================================================
// impact
// ============================================================================

async function cmdImpact() {
  const pos = positional(subArgs);
  const qname = pos[0];
  const filePath = getFlag(subArgs, '--file');
  const depth = getInt(subArgs, '--depth') ?? 2;
  if (!qname) {
    stderr.write('codegraph impact: missing <qname>\n');
    exit(2);
  }
  const resp = await get('/api/projectGraph/impact', { qname, filePath, depth });
  const data = await resp.json();
  await requireOneTarget(data);
  if (wantJson) { await emitJson(counted(data, data.nodes)); exitFound(data.nodes?.length ?? 0); }

  const nodes = data.nodes || [];
  // A traversal bound, not a page: there is no offset that reaches the rest.
  await note(data.truncated
    ? `${plural(nodes.length, 'node')} within depth ${depth} (capped) — impact truncated at server cap (500). Narrow the query or lower --depth.`
    : `${plural(nodes.length, 'node')} within depth ${depth}`);
  for (const n of nodes) {
    const s = n.symbol;
    stdout.write(`d=${n.depth}\t${s.filePath}:${s.declLine ?? s.startLine}\t${s.qualifiedName}\n`);
  }
  await writeOutput();
  exitFound(nodes.length);
}

// ============================================================================
// file
// ============================================================================

async function cmdFile() {
  const pos = positional(subArgs);
  const path = pos[0];
  if (!path) {
    stderr.write('codegraph file: missing <path>\n');
    exit(2);
  }
  const resp = await get('/api/projectGraph/file', { path });
  const data = await resp.json();
  if (wantJson) { await emitJson(counted(data, data.symbols)); exitFound(data.symbols?.length ?? 0); }

  const syms = data.symbols || [];
  await note(plural(syms.length, 'top-level symbol'));
  for (const s of syms) {
    stdout.write(`${s.kind}\t${s.startLine}-${s.endLine}\t${s.qualifiedName}\n`);
  }
  await writeOutput();
  exitFound(syms.length);
}

// ============================================================================
// coedit
// ============================================================================

async function cmdCoedit() {
  const pos = positional(subArgs);
  const filePath = pos[0];
  const commits = getInt(subArgs, '--commits') ?? 100;
  if (!filePath) {
    stderr.write('codegraph coedit: missing <path>\n');
    exit(2);
  }
  const resp = await get('/api/projectGraph/coedit', { filePath, commits });
  const data = await resp.json();
  if (wantJson) {
    const rows = [...(data.history ?? []), ...(data.uncommitted ?? [])];
    await emitJson(counted(data, rows));
    exitFound(rows.length);
  }

  const history = data.history || [];
  const uncommitted = data.uncommitted || [];
  if (history.length === 0 && uncommitted.length === 0) {
    stderr.write(`# no cooccurrence (totalCommits=${data.totalCommits})\n`);
    exit(1);
  }
  await note(`${plural(history.length + uncommitted.length, 'file')}: ${history.length} co-edited in the last ${plural(data.totalCommits, 'commit')} · ${uncommitted.length} uncommitted`);
  // stdout is only rows: `n/total` rows are history, `-` rows the working tree.
  for (const h of history) {
    stdout.write(`${h.cooccurrence}/${data.totalCommits}\t${h.filePath}\n`);
  }
  for (const f of uncommitted) stdout.write(`-\t${f}\n`);
  await writeOutput();
  exit(0);
}

// ============================================================================
// related
// ============================================================================

async function cmdRelated() {
  const pos = positional(subArgs);
  const qname = pos[0];
  const filePath = getFlag(subArgs, '--file');
  const top = getInt(subArgs, '--top') ?? 10;
  const include = getFlag(subArgs, '--include') ?? 'all';
  if (!qname) {
    stderr.write('codegraph related: missing <qname>\n');
    exit(2);
  }
  const resp = await get('/api/projectGraph/related', {
    qname, filePath, topK: top, include,
  });
  const data = await resp.json();
  await requireOneTarget(data);
  if (wantJson) { await emitJson(counted(data, data.results)); exitFound(data.results?.length ?? 0); }

  const results = data.results || [];
  // A ranking cut, not a page: --top asks for more.
  await note(results.length >= top
    ? `top ${plural(results.length, 'related symbol')} (--top ${top}; raise it for more)`
    : plural(results.length, 'related symbol'));
  for (const r of results) {
    const rels = (r.relations || []).map((x) => x.type).join(',');
    stdout.write(`${r.score.toFixed(2)}\t${r.filePath}:${r.declLine ?? r.startLine}\t${r.qualifiedName}\t<${rels}>\n`);
  }
  await writeOutput();
  exitFound(results.length);
}

// ============================================================================
// affected — inherits the original cock-affected.mjs behaviour
// ============================================================================

async function cmdAffected() {
  // Affected is special: accepts file list via positional or --stdin, and
  // has dedicated text modes (--as-cmd / --json / plain).
  //
  // --as-cmd is intentionally generic (not --as-jest etc.) because:
  //   - test runners differ across project ecosystems (jest, vitest, bun
  //     test, playwright test, pytest, go test, cargo test, ...)
  //   - our isTestFile() already detects test files for JS/TS/Python/Go/Rust
  //   - hardcoding `jest` here would mis-format outputs in any non-Jest
  //     project, while still claiming the files are runnable.
  // The user passes whatever shell prefix matches their setup.
  let useStdin = false;
  let asCmd; // string runner prefix (e.g. "jest", "vitest run", "pytest -v")
  let includeAll = false;
  const files = [];
  let depth = 10;
  let filter;
  const testGlobs = {};
  for (let i = 0; i < subArgs.length; i++) {
    const a = subArgs[i];
    if (a === '--stdin') useStdin = true;
    else if (a === '--as-cmd') {
      asCmd = subArgs[++i];
      if (!asCmd) {
        stderr.write('codegraph affected: --as-cmd requires a runner string (e.g. "jest", "vitest run", "pytest -v")\n');
        exit(2);
      }
    }
    else if (a === '--include-all') includeAll = true;
    else if (a === '--json') { /* already handled */ }
    else if (a === '--depth') { depth = parseInt(subArgs[++i], 10) || depth; }
    else if (a === '--filter') { filter = subArgs[++i]; }
    else if (testValueFlag(a)) readTestFlag(testGlobs, a, () => subArgs[++i]);
    else if (a.startsWith('-')) {
      stderr.write(`codegraph affected: unknown flag "${a}"\n`);
      exit(2);
    } else {
      files.push(a);
    }
  }

  if (useStdin) {
    const lines = await readStdinLines();
    files.push(...lines);
  }
  if (files.length === 0) {
    stderr.write('codegraph affected: no files provided (pass file args or use --stdin)\n');
    exit(2);
  }

  const payload = {
    cwd: logicalCwd(),
    files,
    depth,
    filter,
    includeAll,
    // Always the JSON answer: plain output is rendered from the same document,
    // so the two formats cannot disagree about what was found.
    format: 'json',
    ...testGlobs,
  };
  const resp = await post('/api/projectGraph/affected', payload);

  const data = await resp.json();
  const paths = data.testFiles ?? [];
  if (wantJson) {
    await emitJson(counted(data, paths));
    exitFound(paths.length);
  }

  const unresolvedHdr = data.unresolved?.length ?? 0;
  const truncated = !!data.stats?.truncated;

  if (unresolvedHdr > 0) {
    stderr.write(
      `codegraph affected: ${unresolvedHdr} input file(s) not found in CodeIndex (deleted, generated, or unsupported language)\n`,
    );
  }
  if (truncated) {
    stderr.write(
      `codegraph affected: BFS hit node cap — results may miss deeper tests\n`,
    );
  }

  if (asCmd) {
    if (paths.length === 0) {
      stderr.write('codegraph affected: no test files — nothing to run\n');
      exit(1);
    }
    await writeOutput(`${asCmd} ${paths.map((p) => JSON.stringify(p)).join(' ')}\n`);
    exit(0);
  }
  await note(plural(paths.length, 'affected test file'));
  if (paths.length) stdout.write(paths.join('\n') + '\n');
  await writeOutput();
  exitFound(paths.length);
}

// Help: rendered from the registry and bin/cli/help/codegraph.mjs.
function printTopHelp() { stdout.write(`${domainHelp('codegraph')}\n`); }
function printSubHelp(name) { stdout.write(`${verbHelp('codegraph', name)}\n`); }

// Exported for cockpit.mjs `await mod.done` pattern.
export const done = Promise.resolve();
