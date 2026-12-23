/**
 * Constraint: CliFlagsAreNeverIgnored (invariant, L3) — PDR-0004.
 *
 * Whatever flags a command is given, it either reads them or runs nothing: for every verb,
 * an unknown flag and a documented flag without its value exit 2 before any request, and
 * `--flag=value` means `--flag value`.
 *
 * Why: each module parsed its own flags and skipped what it did not know. 96 of 123 verbs
 * ran with a misspelt flag, and `comment send <id> --clear --file` sent and then deleted
 * every comment of the project. A caller that guesses a flag must be told it guessed wrong.
 *
 * One check for all (bin/cli/flags.mjs), against the verb's help; that the help names every
 * flag the code reads is constraints/cli-help-is-per-verb.test.ts.
 */
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry } from './cliHarness';

interface Flags {
  flagsOf(domain: string, verb?: string): Map<string, boolean>;
  checkFlags(domain: string, verb: string | undefined, args: string[]): { args?: string[]; problem?: string };
}
let reg: Registry;
let flags: Flags;
beforeAll(async () => {
  reg = await loadRegistry();
  flags = (await import(pathToFileURL(join(ROOT, 'bin/cli/flags.mjs')).href)) as Flags;
});
afterAll(cleanupAll);

/** Runs every argv, a few at a time, each against a stub of its own; returns those not refused. */
async function accepted(argvs: string[][]): Promise<string[]> {
  const out: string[] = [];
  const queue = [...argvs];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let argv = queue.shift(); argv; argv = queue.shift()) {
      const { port, hits } = await startStub();
      const r = await runCli(argv, { port });
      if (r.code !== 2 || hits.length) out.push(`cockpit ${argv.join(' ')}: exit ${r.code}, ${hits.length} request(s)`);
    }
  }));
  return out;
}

describe('CliFlagsAreNeverIgnored', () => {
  it('an unknown flag stops every verb before it does anything', async () => {
    const argvs = probesOf(reg).map((p) => [...p.argv, '--no-such-flag']);
    expect(argvs.length).toBeGreaterThan(100);
    expect(await accepted(argvs)).toEqual([]);
  }, 120_000);

  it('so does a flag whose value was left out', async () => {
    const argvs: string[][] = [];
    for (const p of probesOf(reg)) {
      // One run per verb proves the check is reached; the rest of its flags are checked in process.
      const valued = [...flags.flagsOf(p.domain, p.verb.verb)].filter(([name, takes]) => takes && name !== 'as' && name !== 'json').map(([name]) => name);
      if (valued.length) argvs.push([...p.argv, `--${valued[0]}`]);
      for (const name of valued) {
        expect(flags.checkFlags(p.domain, p.verb.verb, [`--${name}`]).problem, `${p.domain} ${p.verb.verb}`).toBe(`--${name} needs a value`);
        expect(flags.checkFlags(p.domain, p.verb.verb, [`--${name}`, '--json']).problem).toBe(`--${name} needs a value`);
        expect(flags.checkFlags(p.domain, p.verb.verb, [`--${name}=a b`]).args).toEqual([`--${name}`, 'a b']);
      }
    }
    expect(argvs.length).toBeGreaterThan(40);
    expect(await accepted(argvs)).toEqual([]);
  }, 120_000);

  it('text that only contains a flag is text, and a value may start with dashes', () => {
    const say = ['comment-1-a', '--force is wrong here'];
    expect(flags.checkFlags('comment', 'edit', say).args).toEqual(say);
    expect(flags.checkFlags('session', 'send', ['--brief', '-']).args).toEqual(['--brief', '-']);
    expect(flags.checkFlags('session', 'send', ['--prompt', '--no-verify']).args).toEqual(['--prompt', '--no-verify']);
    expect(flags.checkFlags('browser', 'drag', ['--dx', '-50']).args).toEqual(['--dx', '-50']);
  });

  it('knows switches from flags with a value', () => {
    const takes = (domain: string, verb: string, flag: string) => flags.flagsOf(domain, verb).get(flag);
    expect(takes('browser', 'assert', 'network')).toBe(false);
    expect(takes('browser', 'emulate', 'network')).toBe(true);
    expect(takes('browser', 'reload', 'no-cache')).toBe(false);
    expect(takes('browser', 'set', 'secure')).toBe(false);
    expect(takes('browser', 'set', 'same-site')).toBe(true);
    expect(takes('browser', 'wait', 'quiet-ms')).toBe(true);
    expect(takes('task', 'add', 'active')).toBe(true);
    expect(takes('codegraph', 'search', 'not-test')).toBe(true);
    expect(takes('terminal', 'output', 'ignore-case')).toBe(false);
    expect(takes('terminal', 'output', 'context')).toBe(true);
    expect(takes('snapshot', 'restore', 'all')).toBe(false);
  });
});
