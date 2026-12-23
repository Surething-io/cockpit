/**
 * cockpit project — the projects in this Cockpit's sidebar (PDR-0004).
 *
 *   cockpit project list [--json]
 *   cockpit project open <dir>
 *   cockpit project close <dir>
 *   cockpit project star | unstar <dir>
 *   cockpit project show <dir>
 *
 * A project is its directory; the path is what other commands take as their cwd.
 */
import { EXIT, callJson, failWith, printJsonDoc, projectDir } from './cli/client.mjs';
import { countBy, emitList } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';
import { show } from './cli/show.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const [verb, dir, ...rest] = args.filter((a) => !a.startsWith('-'));

function usage(msg) {
  process.stderr.write(`cockpit project: ${msg}\n  see: cockpit project --help\n`);
  process.exit(EXIT.USAGE);
}

const call = (path, opts) => callJson(path, opts).catch((err) => failWith('cockpit project', err));

async function list() {
  const data = await call('/api/projects');
  // `number` is the one the sidebar shows, and the user says ("project 3").
  const rows = (data?.projects ?? []).map((p, i) => ({ number: i + 1, cwd: p.cwd, starred: !!p.starred }));
  const listed = emitList({
    key: 'projects', items: rows, noun: 'project', json,
    breakdown: countBy(rows, (p) => (p.starred ? 'starred' : null)),
    line: (p) => `${String(p.number).padEnd(2)}  ${p.cwd}${p.starred ? '  ★' : ''}`,
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

/** verb → where it goes, what it adds to the body, how to say it happened. */
const CHANGES = {
  open: { path: '/api/projects/open', said: (d) => (d.opened === false ? 'already open' : 'opened') },
  close: { path: '/api/projects/close', said: () => 'closed' },
  star: { path: '/api/projects/star', body: { starred: true }, said: (d) => (d.changed === false ? 'already starred' : 'starred') },
  unstar: { path: '/api/projects/star', body: { starred: false }, said: (d) => (d.changed === false ? 'already unstarred' : 'unstarred') },
};

/** The one directory argument, as the server knows it. */
function directory(what) {
  if (!dir) usage(`${what} needs the project's directory`);
  if (rest.length) usage(`one directory at a time — quote a path with spaces (got also "${rest.join(' ')}")`);
  return projectDir(dir);
}

async function change(what) {
  const cwd = directory(what);
  const { path, body, said } = CHANGES[what];
  const data = await call(path, { method: 'POST', body: { cwd, ...body } });
  if (json) { printJsonDoc(data); return; }
  console.log(`${said(data)}  ${data.cwd}`);
}

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    process.stdout.write(`${domainHelp('project')}\n`);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (verb === 'list') return list();
  if (Object.hasOwn(CHANGES, verb)) return change(verb);
  if (verb === 'show') {
    const cwd = directory('show');
    return show({ cwd }, cwd, { json }).catch((err) => failWith('cockpit project', err));
  }
  usage(`unknown verb "${verb}"`);
}

export const done = run();
