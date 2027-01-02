/**
 * `cockpit guide --install` / `--uninstall` (PDR-0004): tell an agent that runs
 * outside Cockpit that the `cockpit` command exists — as a skill of that agent.
 *
 *   ~/.claude/skills/<cli>/SKILL.md     Claude Code
 *   ~/.codex/skills/<cli>/SKILL.md      Codex
 *
 * (`<cli>` is `cockpit`, or `cockpit-dev` for the dev entry, so the two never
 * overwrite each other.)
 *
 * Why a skill and not a block in CLAUDE.md / AGENTS.md: those files are the
 * user's own; a skill is a directory of ours that install creates and uninstall
 * deletes, with no text of theirs to splice. And only its one-line description
 * sits in the agent's context — the body is read when the task calls for it —
 * so the description carries the triggers (a secret, cross-project code search,
 * past sessions, a logged-in browser, …).
 *
 * The body is a POINTER to `cockpit guide`, never a copy of it: the guide
 * describes the installed version, so a copy would go
 * stale on the next update while the pointer stays true.
 *
 * Ours or not is decided by the MANAGED line in SKILL.md: a skill of the same
 * name the user wrote is never overwritten or removed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const MANAGED = '<!-- managed by `cockpit guide --install`; remove with `cockpit guide --uninstall` -->';

/** The agents whose skills directory we know: home dir under ~. */
export const AGENTS = {
  claude: '.claude',
  codex: '.codex',
};

/** SKILL.md for the command `cli`. */
export function skillText(cli) {
  return [
    '---',
    `name: ${cli}`,
    'description: >-',
    "  Cockpit, a local hub on this machine, reached with the `" + cli + "` command. Use when you need",
    '  a password, token or other secret from the user (ask through it, never in chat); search or',
    "  trace code across the user's projects; find or reuse past agent sessions; drive a real",
    '  Chrome with their logins; keep a long-running terminal; schedule a task; or snapshot and',
    '  restore a project before a risky change.',
    '---',
    MANAGED,
    '',
    '# Cockpit',
    '',
    `Run \`${cli} guide\` first: the manual for the installed version (what Cockpit is made of, how to`,
    `reach a goal with it, what to ask the user first). \`${cli} <domain> --help\` covers one domain.`,
    '',
    `- Name yourself on every call: \`--as <name>\` or \`COCKPIT_CALLER=<name>\`. What you change`,
    '  shows up on the Cockpit board under that name, with a link — tell the user where to look.',
    `- Secrets: \`${cli} secret "<what it is for>"\` asks the user on the board and prints the value`,
    '  to stdout. Pipe it where it is needed; never echo it or ask for it in chat.',
    '- `--json` gives one JSON document per call; exit 0 ok, 1 empty or declined, 2 usage, 3 server',
    '  unreachable. No server running? The command starts one.',
    '',
  ].join('\n');
}

const isOurs = (text) => text.includes(MANAGED);

/** The SKILL.md paths to touch. Throws an Error with a usage message. */
export function targetsOf({ agents, cli, home = homedir() }) {
  for (const a of agents) {
    if (!AGENTS[a]) throw new Error(`unknown agent "${a}" (known: ${Object.keys(AGENTS).join(', ')})`);
  }
  const chosen = agents.length ? [...new Set(agents)] : Object.keys(AGENTS).filter((a) => existsSync(join(home, AGENTS[a])));
  return chosen.map((a) => join(home, AGENTS[a], 'skills', cli, 'SKILL.md'));
}

const writeAtomic = (file, text) => {
  const tmp = `${file}.cockpit-${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};

/**
 * Apply to one SKILL.md. Returns
 * 'installed' | 'updated' | 'unchanged' | 'removed' | 'absent' | 'not ours'.
 */
export function applyTo(file, { uninstall, cli }) {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (before !== null && !isOurs(before)) return 'not ours';
  if (uninstall) {
    if (before === null) return 'absent';
    rmSync(file);
    const dir = join(file, '..');
    if (readdirSync(dir).length === 0) rmdirSync(dir);
    return 'removed';
  }
  const after = skillText(cli);
  if (after === before) return 'unchanged';
  mkdirSync(join(file, '..'), { recursive: true });
  writeAtomic(file, after);
  return before === null ? 'installed' : 'updated';
}

/** CLI entry: args after `guide`. Returns the exit code. */
export function runGuideInstall(args, { cli, home = homedir(), out = process.stdout, err = process.stderr } = {}) {
  const uninstall = args.includes('--uninstall');
  const agents = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--for') agents.push(args[++i] ?? '');
    else if (a.startsWith('--for=')) agents.push(a.slice('--for='.length));
    else if (a === '--install' || a === '--uninstall') continue;
    else {
      err.write(`cockpit guide: unknown option ${a}\n`);
      return 2;
    }
  }
  let files;
  try {
    files = targetsOf({ agents, cli, home });
  } catch (e) {
    err.write(`cockpit guide: ${e.message}\n`);
    return 2;
  }
  if (files.length === 0) {
    err.write(`cockpit guide: no agent found (looked for ${Object.values(AGENTS).map((d) => `~/${d}`).join(', ')}); name one with --for\n`);
    return 1;
  }
  let code = 0;
  for (const file of files) {
    const result = applyTo(file, { uninstall, cli });
    if (result === 'not ours') {
      err.write(`cockpit guide: ${file} is a skill of the same name that this command did not write; left alone\n`);
      code = 1;
      continue;
    }
    out.write(`${result.padEnd(9)} ${file}\n`);
  }
  return code;
}
