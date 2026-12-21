/**
 * cockpit snapshot — mark the project tree, diff between marks, undo to a mark
 * (PDR-0004). Backed by Cockpit's shadow-git snapshots: they hold the
 * engineer's uncommitted and untracked work too, so an agent can measure and
 * undo exactly its own edits where the project's git cannot.
 *
 *   M0=$(cockpit snapshot mark "before")          # stdout is the hash alone
 *   cockpit snapshot diff --base "$M0"            # head defaults to a fresh mark
 *   cockpit snapshot restore --base "$M0" --file src/a.ts --file src/b.ts
 *
 * Every call goes through bin/cli/client.mjs; the dispatcher adds the `--json`
 * envelope and the board link (bin/cli/output.mjs, stderr).
 */
import { EXIT, callJson, failWith, projectDir } from './cli/client.mjs';

const HELP = `Usage:
  cockpit snapshot mark [LABEL]                       Mark the tree as it is now; prints the hash
  cockpit snapshot diff --base HASH [--head HASH]     What changed between two marks
                        [--file PATH]                 (head: a fresh mark of the tree now)
  cockpit snapshot restore --base HASH --file PATH…   Put those files back as they were at the mark
  cockpit snapshot restore --base HASH --all          …or every file changed since (also reverts
                                                      anyone else's edits to them)
Options:
  --cwd DIR    Project (default: $COCKPIT_CWD, else the current directory)
  --json       One JSON document

A mark holds uncommitted and untracked work, so a diff between two marks is
exactly what happened in between — whoever's git state that is.

Exit: 0 ok · 1 no changes · 2 usage / rejected · 3 server unreachable
`;

const REPEATABLE = new Set(['file']);
const BOOLEAN = new Set(['json', 'help', 'all']);

function parse(argv) {
  const pos = [];
  const flags = { file: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const key = a.slice(2, eq > 0 ? eq : undefined);
    const value = eq > 0 ? a.slice(eq + 1) : BOOLEAN.has(key) ? true : argv[++i];
    if (REPEATABLE.has(key)) flags[key].push(value);
    else flags[key] = value;
  }
  return { pos, flags };
}

function usage(msg) {
  process.stderr.write(`cockpit snapshot: ${msg}\n  see: cockpit snapshot --help\n`);
  process.exit(EXIT.USAGE);
}

const fail = (err) => failWith('cockpit snapshot', err);

async function mark(cwd, label) {
  const r = await callJson('/api/snapshots/mark', { method: 'POST', body: { cwd, label } }).catch(fail);
  if (!r?.hash) usage(`nothing to mark in ${cwd}`);
  return r;
}

async function run() {
  const { pos, flags } = parse(process.argv.slice(2));
  const [verb, ...rest] = pos;
  if (flags.help || !verb) {
    process.stdout.write(HELP);
    process.exit(verb || flags.help ? EXIT.OK : EXIT.USAGE);
  }
  const cwd = projectDir(flags.cwd);

  if (verb === 'mark') {
    const r = await mark(cwd, rest.join(' ') || 'cockpit snapshot mark');
    process.stdout.write(flags.json ? `${JSON.stringify({ hash: r.hash, cwd })}\n` : `${r.hash}\n`);
    return;
  }

  if (verb === 'diff') {
    if (!flags.base) usage('diff needs --base HASH (a mark)');
    const head = flags.head ?? (await mark(cwd, 'cockpit snapshot diff')).hash;
    const files = flags.file.length ? flags.file : [undefined];
    const all = [];
    let truncated = false;
    for (const file of files) {
      const r = await callJson('/api/snapshots/range-diff', { query: { cwd, base: flags.base, head, file } }).catch(fail);
      all.push(...(r?.files ?? []));
      truncated ||= !!r?.truncated;
    }
    const rows = all.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions, binary: f.binary }));
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ base: flags.base, head, files: rows, truncated })}\n`);
    } else {
      for (const f of rows) console.log(`${f.binary ? 'bin' : `+${f.additions}`}\t${f.binary ? '' : `-${f.deletions}`}\t${f.status}\t${f.path}`);
      if (truncated) process.stderr.write('(truncated: more files changed than one answer holds — pass --file)\n');
      if (!flags.head) process.stderr.write(`head ${head}\n`);
    }
    if (rows.length === 0) process.exit(EXIT.EMPTY);
    return;
  }

  if (verb === 'restore') {
    if (!flags.base) usage('restore needs --base HASH (a mark)');
    if (!flags.file.length && !flags.all) {
      usage('name the files to put back (--file PATH, repeatable), or --all — which also reverts anyone else\'s edits to them');
    }
    const r = await callJson('/api/snapshots/restore', {
      method: 'POST',
      body: { cwd, base: flags.base, ...(flags.all ? {} : { files: flags.file }) },
    }).catch(fail);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ base: r?.base, head: r?.head, restored: r?.restored ?? [] })}\n`);
    } else {
      for (const f of r?.restored ?? []) console.log(`${f.action}\t${f.path}`);
      if (!(r?.restored ?? []).length) process.stderr.write('nothing to restore: no such file changed since the mark\n');
    }
    return;
  }

  usage(`unknown verb "${verb}"`);
}

export const done = run();
