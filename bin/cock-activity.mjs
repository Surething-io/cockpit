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
import { domainHelp } from './cli/help.mjs';
import { given } from './cli/flags.mjs';

/** Page size for reading the whole ledger when filtering (the route's maximum). */
const PAGE = 2000;

const { words: [verb], flags } = given('activity');
const json = !!flags.json;

function usage(msg) {
  process.stderr.write(`cockpit activity: ${msg}\nRun \`cockpit activity --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

async function run() {
  if (flags.help || !verb) {
    console.log(domainHelp('activity'));
    process.exit(verb || flags.help ? EXIT.OK : EXIT.USAGE);
  }
  if (verb !== 'list') usage(`unknown verb "${verb}" — one of: list`);
  const limit = flags.limit === undefined ? 50 : Number(flags.limit);
  if (!Number.isInteger(limit) || limit < 1) usage('--limit needs a whole number, 1 or more');
  const cwd = flags.cwd === undefined ? undefined : projectDir(flags.cwd);
  const caller = flags.caller;
  const offset = offsetFlag(flags);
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
