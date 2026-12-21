/**
 * cockpit activity — what `cockpit` commands changed, from any caller (PDR-0004).
 *
 *   cockpit activity list [--limit N] [--offset N] [--cwd DIR] [--caller NAME] [--json]
 *
 * The ledger the board's Activity view shows (activityLedger.mjs): one entry per
 * change a CLI write made — when, who, which command, where. An agent reads it
 * to see what was done here before it (by another agent, a script, itself).
 */
import { EXIT, callJson, failWith, projectDir } from './cli/client.mjs';
import { emitList, offsetFlag } from './cli/list.mjs';

const HELP = `Usage: cockpit activity list [--limit N=50] [--offset N] [--cwd DIR] [--caller NAME] [--json]
  Changes made through the cockpit CLI, newest first: when, who (--as / COCKPIT_CALLER),
  which command, in which project, and where to see it. stderr says how many there are
  and the command for the next page.

  --limit N       at most N entries (after the filters)
  --offset N      skip the newest N (the next page)
  --cwd DIR       only changes in this project
  --caller NAME   only changes by this caller
  --json          one JSON document with "version"

Exit: 0 ok · 1 nothing recorded · 2 usage · 3 server unreachable`;

/** Page size for reading the whole ledger when filtering (the route's maximum). */
const PAGE = 2000;

const args = process.argv.slice(2);
const VALUED = ['--limit', '--cwd', '--caller', '--offset'];
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i !== -1) return args[i + 1];
  return args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
};
const json = args.includes('--json');
const [verb] = args.filter((a, i) => !a.startsWith('-') && !VALUED.includes(args[i - 1]));

function usage(msg) {
  process.stderr.write(`cockpit activity: ${msg}\nRun \`cockpit activity --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    console.log(HELP);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (verb !== 'list') usage(`unknown verb "${verb}" — one of: list`);
  const limit = flag('limit') === undefined ? 50 : Number(flag('limit'));
  if (!Number.isInteger(limit) || limit < 1) usage('--limit needs a whole number, 1 or more');
  const cwd = flag('cwd') === undefined ? undefined : projectDir(flag('cwd'));
  const caller = flag('caller');
  const offset = offsetFlag({ offset: flag('offset') });
  const get = (query) => callJson('/api/activity', { query }).catch((err) => failWith('cockpit activity', err));
  let entries;
  let total;
  if (cwd === undefined && caller === undefined) {
    const data = await get({ limit, offset });
    entries = data?.entries ?? [];
    total = data?.total ?? entries.length;
  } else {
    // A filter has to see the whole ledger (it is bounded, see activityLedger.mjs) to count exactly.
    const all = [];
    for (let at = 0; ; ) {
      const data = await get({ limit: PAGE, offset: at });
      const page = data?.entries ?? [];
      all.push(...page);
      at += page.length;
      if (!page.length || at >= (data?.total ?? 0)) break;
    }
    const matched = all.filter((e) => (cwd === undefined || e.cwd === cwd) && (caller === undefined || e.caller === caller));
    entries = matched.slice(offset, offset + limit);
    total = matched.length;
  }
  const when = (e) => new Date(e.at).toISOString().slice(0, 19).replace('T', ' ');
  const listed = emitList({
    key: 'entries', items: entries, total, offset, noun: ['change', 'changes'], json,
    line: (e) => `${when(e)}  ${e.caller.padEnd(14)}  ${e.command.padEnd(18)}  ${e.cwd ?? ''}${e.link ? `  ${e.link}` : ''}`,
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

export const done = run();
