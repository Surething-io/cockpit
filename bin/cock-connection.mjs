#!/usr/bin/env node

/**
 * cockpit connection — cross-type bubble enumeration.
 *
 * One subcommand:
 *
 *   cockpit connection list [--cwd PATH] [--all] [--json]
 *
 * Returns a unified listing of terminal + browser bubbles, each with the
 * user-set `title` (if any). Designed for /cc slash mode and ad-hoc
 * "what bubbles exist in this project" lookups before driving them via
 * `cockpit terminal <id> ...` / `cockpit browser <id> ...`.
 *
 * By default only alive bubbles (running terminal / connected browser)
 * are returned. Pass `--all` to include stale entries.
 */
import { cockpitFetch, exitCodeForStatus, projectDir, serverBase } from './cli/client.mjs';
import { countBy, emitList, oneLine } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';

const argv = process.argv.slice(2);

const baseUrl = serverBase();

const { stdout, stderr, exit } = process;

function printHelp() {
  stdout.write(`${domainHelp('connection')}\n`);
}

if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
  printHelp();
  exit(0);
}

const sub = argv[0];
if (sub !== 'list') {
  stderr.write(`Unknown subcommand: ${sub}\n`);
  stderr.write(`Run \`cockpit connection --help\` to see usage.\n`);
  exit(2);
}

// Parse list-subcommand flags.
const rest = argv.slice(1);
const flags = { cwd: undefined, all: false, json: false };
for (let i = 0; i < rest.length; i++) {
  const tok = rest[i];
  if (tok === '--all') flags.all = true;
  else if (tok === '--json') flags.json = true;
  else if (tok === '--cwd') {
    flags.cwd = rest[++i];
    if (!flags.cwd) {
      stderr.write('Missing value for --cwd\n');
      exit(2);
    }
  } else if (tok === '--help' || tok === '-h') {
    printHelp();
    exit(0);
  } else {
    stderr.write(`Unknown flag: ${tok}\n`);
    exit(2);
  }
}

// Hit the server.
let data;
try {
  const body = {};
  if (flags.cwd) body.cwd = projectDir(flags.cwd);
  if (flags.all) body.all = true;
  const res = await cockpitFetch('/api/connection/list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) {
    stderr.write(`HTTP ${res.status}: ${j?.error || 'unknown error'}\n`);
    exit(res.ok ? 3 : exitCodeForStatus(res.status));
  }
  data = j.data;
} catch (err) {
  if (err?.cause?.code === 'ECONNREFUSED') {
    stderr.write(`Connection refused: Cockpit server not running at ${baseUrl}\n`);
  } else {
    stderr.write(`Error: ${err.message}\n`);
  }
  exit(3);
}

// Plain text: TAB-separated, one line per bubble (the summary goes to stderr).
//   <type>  <shortId>  <title>  <projectCwd>  <command-or-empty>
const TYPE_LABEL = { terminal: 'term', browser: 'brow' };
const rows = Array.isArray(data) ? data : [];
const listed = emitList({
  key: 'connections', items: rows, noun: 'connection', json: flags.json,
  breakdown: countBy(rows, (c) => c.type),
  line: (c) => [
    TYPE_LABEL[c.type] || c.type, c.shortId, c.title || '(none)', c.projectCwd || '?',
    (c.command || '').replace(/\s+/g, ' ').slice(0, 120),
  ].map(oneLine).join('\t'),
});
// Empty list — exit 1 so callers can short-circuit cleanly.
exit(listed ? 0 : 1);
