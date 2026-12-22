/**
 * Constraint: SkillsReachCockpitThroughCli (architecture rule, L4) — PDR-0004.
 *
 * Every builtin skill reaches Cockpit through the `cockpit` CLI. No file under
 * skills/ names a Cockpit `/api/` URL, templated (`{{BASE_URL}}/api/…`) or
 * literal (`http://localhost:3457/api/…`), and no `curl` takes its URL from a
 * shell variable (`curl "$B/crap"`) — the shape every old recipe had after its
 * base was set once, which the URL patterns cannot see. `/html-lib/*` stays a
 * plain static URL.
 *
 * And every command is spelled `{{COCKPIT_CLI}} <command>`, never `cockpit
 * <command>`: the placeholder expands to the CLI of the server that runs the
 * skill (the shim, bin/cli/shim.mjs). A bare `cockpit` is whatever PATH finds
 * first — for a dev instance never this checkout, and a login shell reorders
 * PATH — so it can drive another version against another data directory.
 * `cockpit-dev` is a different word and stays allowed: it is how a user
 * explicitly addresses the dev instance.
 *
 * Why: the curl recipes only worked inside an agent Cockpit spawned itself
 * ({{BASE_URL}} filled in, COCKPIT_RUN_ID set), and they carried protocol detail
 * in prose — three copies of one poll loop, a header every delegate call had to
 * remember, two different ways to follow up a session.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';
import { ROOT, loadRegistry } from './cliHarness';

const SKILLS = join(ROOT, 'skills');

/** A Cockpit API URL in any spelling an agent could run. */
const API_URL = /(\{\{BASE_URL\}\}|https?:\/\/(localhost|127\.0\.0\.1)(:\d+|:\$\{?\w+\}?)?)\/api\//;
/** A curl whose URL starts with a shell variable: a base set elsewhere, i.e. a server. */
const CURL_FROM_VAR = /\bcurl\b[^\n`]*\s["']?\$\{?\w+\}?\//;

/** `cockpit` followed by any command the registry knows (domains and local commands). */
async function barePattern() {
  const reg = (await loadRegistry()) as Awaited<ReturnType<typeof loadRegistry>> & {
    LOCAL_COMMANDS: { name: string }[];
  };
  const names = [...reg.DOMAINS.map((d) => d.name), ...reg.LOCAL_COMMANDS.map((c) => c.name)];
  return { BARE_COMMAND: new RegExp(`(?<![\\w{}/.-])cockpit (${names.join('|')})\\b`) };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('SkillsReachCockpitThroughCli', () => {
  it('no shipped skill file names a Cockpit /api/ URL', () => {
    const offenders: string[] = [];
    for (const file of walk(SKILLS)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (API_URL.test(line) || CURL_FROM_VAR.test(line)) offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(offenders, `use the cockpit CLI instead:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('no shipped skill runs a bare `cockpit <command>`', async () => {
    const { BARE_COMMAND } = await barePattern();
    const offenders: string[] = [];
    for (const file of walk(SKILLS)) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (BARE_COMMAND.test(line)) offenders.push(`${relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(offenders, `write {{COCKPIT_CLI}} <command>:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the bare-command pattern tells a command from the placeholder and from prose', async () => {
    const { BARE_COMMAND } = await barePattern();
    for (const s of [
      'cockpit secret "sudo password" | sudo -S true',
      '/cc cockpit terminal bmfb look at the logs',
      'G() { cockpit codegraph "$@"; }',
      '`cockpit session <id> wait`',
    ]) expect(BARE_COMMAND.test(s), s).toBe(true);
    for (const s of [
      '{{COCKPIT_CLI}} secret "sudo password"',
      'they write `cockpit-dev terminal …`',
      'Drive the running Cockpit server through its CLI',
      'what cockpit commands changed',
    ]) expect(BARE_COMMAND.test(s), s).toBe(false);
  });

  it('the pattern catches every spelling the skills have used', () => {
    for (const s of [
      'curl -fsS "{{BASE_URL}}/api/sessions/status"',
      'B="{{BASE_URL}}/api/projectGraph"',
      'curl -fsS "http://localhost:3457/api/projectGraph/search?cwd=$PWD"',
      'fetch(`http://localhost:${port}/api/x`)',
    ]) expect(API_URL.test(s), s).toBe(true);
    for (const s of [
      'curl -fsS "{{BASE_URL}}/html-lib/theme.css"',
      'the `/api/commands` autocomplete route reads it',
    ]) expect(API_URL.test(s), s).toBe(false);
  });
});
