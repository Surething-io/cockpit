/**
 * The list contract every listing command shares (PDR-0004), in one place so
 * no command can drop part of a list without saying so:
 *
 *   - stdout: one line per item, nothing else, so `| head`, `| wc -l`, `xargs`
 *     and `cut` see items. A line never contains a newline (an item's own
 *     newlines become ` ↵ `). `--long` lets a command print more per item.
 *   - stderr: one summary line starting with `# `, printed BEFORE the items: how
 *     many, and — when the list is only part of what exists — the range, the
 *     total, and the exact command that fetches the rest (`--offset N` on the
 *     same argv). On stderr so pipes never see it; first so that output cut at
 *     its tail (`2>&1 | head`, a tool keeping the head of long output) keeps it. A list the server
 *     caps without paging (a traversal bound) says so with a hint instead.
 *   - `--json`: the payload's fields plus `total`, `offset`, `truncated` and
 *     `next` (`{ offset, command }`, or null when this page reaches the end).
 *
 * An agent that saw `truncated` runs `next.command` and gets the remainder;
 * nothing it needs is behind a silent cap.
 *
 * Pinned by constraints/cli-lists-say-how-many.test.ts.
 */
import { dirname, resolve } from 'node:path';
import { COCKPIT_HOME_DIR } from '../cockpitHome.mjs';
import { onWords, printJsonDoc } from './client.mjs';
import { shellWord } from '../../packages/shared/utils/src/shellWord.mjs';
import { given } from './flags.mjs';

let domainName = null;

/** Called by the dispatcher: the domain word the module's argv no longer has. */
export function setListDomain(name) {
  domainName = name;
}

/**
 * How to call this same CLI again: the server's shim when it is this data dir's
 * (an agent's shell inherits COCKPIT_CLI from whichever server spawned it, which
 * need not be the one this run talks to), else the command name.
 */
export function cliName() {
  const shim = process.env.COCKPIT_CLI;
  if (shim && resolve(dirname(shim), '..') === resolve(COCKPIT_HOME_DIR)) return shim;
  return process.env.COCKPIT_ENV === 'dev' ? 'cockpit-dev' : 'cockpit';
}

/** The command that repeats this one from `offset`: same words, `--json` and any `--offset` dropped. */
export function nextCommand(offset, { json = false } = {}) {
  const args = [];
  const argv = given(domainName).args;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--offset') { i++; continue; }
    if (a === '--json') continue;
    args.push(a);
  }
  const words = [cliName(), ...onWords(), ...(domainName ? [domainName] : []), ...args, '--offset', String(offset)];
  if (json) words.push('--json');
  return words.map(shellWord).join(' ');
}

/** `--offset N` / `--offset=N` from parsed flags or raw args; 0 when absent or invalid. */
export function offsetFlag(flags) {
  const n = Number.parseInt(String(flags?.offset ?? '0'), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const flatten = (text) => String(text ?? '').replace(/\s*\r?\n\s*/g, ' ↵ ').trim();

/** A field of a line: no newlines, no tabs (a line may be tab-separated). */
export function oneLine(text) {
  return flatten(text).replace(/\t/g, ' ');
}

function plural(n, noun) {
  const [one, many] = Array.isArray(noun) ? noun : [noun, `${noun}s`];
  return n === 1 ? one : many;
}

/**
 * Print a list under the contract above.
 *
 *   key        the JSON field the items go under
 *   items      this page's items
 *   total      how many exist (default: items.length — the list is complete)
 *   offset     where this page starts
 *   noun       'task' or ['entry', 'entries']
 *   line       item → its line (human output)
 *   long       print `detail(item)` (may be several lines) instead of `line`
 *   breakdown  'a · b' appended to a complete summary
 *   capped     a hint for a list cut by a bound that paging cannot get past
 *   doc        extra fields for the JSON document
 *   json       print the JSON document instead
 *
 * Returns whether anything was listed, so callers can exit 1 on empty.
 */
export function emitList({ key, items, total = items.length, offset = 0, noun, line, long = false, detail, breakdown, capped, doc = {}, json }) {
  const end = offset + items.length;
  const truncated = end < total;
  const next = truncated && !capped ? { offset: end, command: nextCommand(end, { json: true }) } : null;
  if (json) {
    printJsonDoc({ ...doc, [key]: items, total, offset, truncated, next, ...(capped && truncated ? { hint: capped } : {}) });
    return items.length > 0;
  }
  const out = [];
  for (const item of items) {
    if (long && detail) out.push(String(detail(item)).replace(/\n+$/, ''), '');
    else out.push(flatten(line(item)));
  }
  let summary;
  if (truncated) {
    summary = `# ${items.length ? `${offset + 1}-${end}` : 'none'} of ${total} ${plural(total, noun)}`;
    summary += capped ? ` (capped) — ${capped}` : ` — rest: ${nextCommand(end)}`;
  } else if (offset > 0) {
    summary = `# ${items.length ? `${offset + 1}-${end}` : 'none'} of ${total} ${plural(total, noun)} (end)`;
  } else {
    summary = `# ${total} ${plural(total, noun)}${breakdown && total ? `: ${breakdown}` : ''}`;
  }
  // The summary goes FIRST: output that gets cut (`2>&1 | head`, a tool that
  // keeps the head of long output) keeps its beginning, so the count and the
  // command for the rest must be there, not after the items.
  process.stderr.write(`${summary}\n`);
  if (out.length) process.stdout.write(`${out.join('\n').replace(/\n+$/, '')}\n`);
  return items.length > 0;
}

/** 'a 3 · b 2' from items grouped by `of(item)`, in first-seen order. */
export function countBy(items, of) {
  const counts = new Map();
  for (const it of items) {
    const k = of(it);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => `${n} ${k}`).join(' · ');
}
