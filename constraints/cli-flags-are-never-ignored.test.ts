/**
 * Constraint: CliFlagsAreNeverIgnored (invariant, L3) — PDR-0004.
 *
 * Whatever flags a command is given, it either reads them or runs nothing: for every verb,
 * an unknown flag and a documented flag without its value exit 2 before any request, and
 * `--flag=value` means `--flag value`. What is not a flag is text and arrives as written.
 *
 * Why: each module parsed its own flags and skipped what it did not know. 96 of 123 verbs
 * ran with a misspelt flag, and `comment send <id> --clear --file` sent and then deleted
 * every comment of the project. A caller that guesses a flag must be told it guessed wrong.
 *
 * Then the entry checked the flags and each module still parsed its own: text starting with
 * dashes passed the check and was dropped or taken for a flag after it (`browser fill` said
 * done and filled in nothing).
 *
 * One reader for all (bin/cli/flags.mjs), against the verb's help; that the help names every
 * flag the code reads is constraints/cli-help-is-per-verb.test.ts.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry } from './cliHarness';

interface Flags {
  flagsOf(domain: string, verb?: string): Map<string, boolean>;
  readFlags(domain: string, verb: string | undefined, args: string[]): { words: string[]; flags: Record<string, string | true>; args: string[]; problem?: string };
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
        expect(flags.readFlags(p.domain, p.verb.verb, [`--${name}`]).problem, `${p.domain} ${p.verb.verb}`).toBe(`--${name} needs a value`);
        expect(flags.readFlags(p.domain, p.verb.verb, [`--${name}`, '--json']).problem).toBe(`--${name} needs a value`);
        expect(flags.readFlags(p.domain, p.verb.verb, [`--${name}=a b`]).args).toEqual([`--${name}`, 'a b']);
      }
    }
    expect(argvs.length).toBeGreaterThan(40);
    expect(await accepted(argvs)).toEqual([]);
  }, 120_000);

  it('accepts what the extension reads: --frame, --exact and --headers reach the page', async () => {
    // Refused from the day flags were checked against the help until 2026-12-23: the
    // extension read them and the website documented them, but no help named them.
    const missing: string[] = [];
    for (const [key, value, argv] of [
      ['frame', 7, ['snapshot', '--frame', '7']],
      ['frame', 7, ['click', '--text', 'Pay', '--frame', '7']],
      ['frame', 7, ['fill', '--selector', 'input', '--value', 'x', '--frame', '7']],
      ['frame', 7, ['wait', '--selector', 'form', '--frame', '7']],
      ['frame', 7, ['assert', '--selector', 'form', '--frame', '7']],
      ['frame', 7, ['evaluate', 'document.title', '--frame', '7']],
      ['exact', true, ['click', '--text', 'Pay', '--exact']],
      ['headers', { 'X-Probe': '1' }, ['fetch', '/api/x', '--headers', '{"X-Probe":"1"}']],
    ] as [string, unknown, string[]][]) {
      const { port, hits } = await startStub();
      const r = await runCli(['browser', 'abcd', ...argv], { port });
      const sent = hits.filter((h) => h.url === `/api/browser/${argv[0]}`).map((h) => JSON.parse(h.body).params?.[key]);
      if (JSON.stringify(sent) !== JSON.stringify([value])) missing.push(`${argv.join(' ')}: exit ${r.code}, sent ${JSON.stringify(sent)}`);
    }
    expect(missing).toEqual([]);
  }, 60_000);

  it('text that only contains a flag is text, and a value may start with dashes', () => {
    const say = ['comment-1-a', '--force is wrong here'];
    expect(flags.readFlags('comment', 'edit', say).words).toEqual(say);
    expect(flags.readFlags('session', 'send', ['--brief', '-']).flags).toEqual({ brief: '-' });
    expect(flags.readFlags('session', 'send', ['--prompt', '--no-verify']).flags).toEqual({ prompt: '--no-verify' });
    expect(flags.readFlags('browser', 'drag', ['--dx', '-50']).flags).toEqual({ dx: '-50' });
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
    // Only quoted in the description, as another command's.
    expect(takes('codegraph', 'affected', 'name-only')).toBeUndefined();
  });

  it('text that starts with dashes arrives as written, wherever a command takes text', async () => {
    const T = '--force is wrong here';
    const S = '00000000-0000-4000-8000-000000000000';
    const R = 'e1#v1';
    const lost: string[] = [];
    for (const argv of [
      ['comment', 'add', 'a.ts:1', T], ['comment', 'comment-1-a', 'edit', T], ['comment', 'send', S, '--prompt', T],
      ['session', S, 'rename', T], ['session', 'search', T], ['session', S, 'send', '--prompt', T],
      ['snapshot', 'mark', T], ['task', 'add', '--in', '1h', '--engine', 'claude', '--prompt', T],
      ['ask', T], ['ask', 'question', T], ['ask', 'q', '--detail', T], ['ask', 'q', '--option', T], ['secret', T], ['secret', 'ask', T],
      ['terminal', 'abcd', 'send', T], ['terminal', 'open', T], ['codegraph', 'search', T], ['bot', 'rm', T],
      ['browser', 'abcd', 'type', R, T], ['browser', 'abcd', 'fill', R, T], ['browser', 'abcd', 'fill', '--selector', 'x', '--value', T],
      ['browser', 'abcd', 'evaluate', T], ['browser', 'abcd', 'evaluate', '--all-frames', T], ['browser', 'abcd', 'click', T],
      ['browser', 'abcd', 'dialog', 'accept', '--text', T], ['browser', 'abcd', 'wait', T],
    ]) {
      const { port, hits } = await startStub();
      const r = await runCli(argv, { port });
      const sent = hits.map((h) => `${decodeURIComponent(h.url.replace(/\+/g, ' '))} ${h.body}`).join('\n');
      if (!sent.includes(T)) lost.push(`cockpit ${argv.join(' ')}: exit ${r.code}, sent ${sent || 'nothing'}`);
    }
    expect(lost).toEqual([]);
  }, 60_000);

  it('text for the page arrives as written: empty, or looking like a number, a boolean or JSON', async () => {
    const R = 'e1#v1';
    const wrong: string[] = [];
    for (const T of ['', '007', '1.10', 'true', '{"a": 1}']) {
      for (const [key, argv] of [
        ['value', ['fill', R, T]], ['value', ['fill', R, '--value', T]], ['value', ['fill', '--ref', R, T]],
        ['value', ['fill', '--selector', 'x', T]], ['value', ['fill', '--selector', 'x', '--value', T]], ['value', ['fill', 'input.x', T]],
        ['value', ['set', '--type', 'cookie', '--name', 'k', '--value', T]],
        ['text', ['type', R, T]], ['text', ['type', R, '--text', T]], ['text', ['dialog', 'accept', '--text', T]],
      ] as [string, string[]][]) {
        const { port, hits } = await startStub();
        const r = await runCli(['browser', 'abcd', ...argv], { port });
        const sent = hits.map((h) => { try { return JSON.parse(h.body).params?.[key]; } catch { return undefined; } });
        if (!sent.includes(T)) wrong.push(`${JSON.stringify(argv)}: exit ${r.code}, sent ${JSON.stringify(sent)}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('browser fill and type without a text are refused, not done with "undefined"', async () => {
    expect(await accepted([
      ['browser', 'abcd', 'fill', 'e1#v1'], ['browser', 'abcd', 'fill', '--selector', 'x'], ['browser', 'abcd', 'type', 'e1#v1'],
    ])).toEqual([]);
  }, 30_000);

  it('no module reads argv itself', () => {
    const offenders = reg.DOMAINS.filter((d) => /process\.argv|\bargv\b(?!\w)|startsWith\((['"])--?\1\)/.test(
      readFileSync(join(ROOT, 'bin', d.handler!), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''))).map((d) => d.handler);
    expect(offenders).toEqual([]);
  });
});
