/**
 * Constraint: CliReadsEveryCommandForm (invariant, L3) — PDR-0004.
 *
 * A command means the same wherever its flags stand: every verb of the registry, with every
 * flag its help documents, in every form (`--f`, `--f V`, `--f=V`), at every position, reads
 * as the same verb, the same words and exactly that flag.
 *
 * Why: the words were read before the verb was known, with the flags of all verbs merged, so
 * a flag that takes a value for one verb took the next word from every other
 * (`browser --json list` had no verb, because `browser fetch --json PATH` exists).
 *
 * The cases are built from the command table, so a new verb or flag is covered by existing.
 * What is expected comes from how a case was built, never from the parser.
 *
 * Two forms cannot be told apart and need `=`; they are skipped here, by rule, not by name:
 * a value that is itself a flag of the verb, and, before the verb, a value that is the name of
 * a verb for which the same flag is a switch. Before the verb a bare --json is the output format.
 */
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry } from './cliHarness';

type Given = Record<string, string | true>;
interface Flags {
  flagsOf(domain: string, verb?: string): Map<string, boolean>;
  readCommand(domain: unknown, args: string[]): { verb: { verb: string } | null; words?: string[]; flags?: Given; problem?: string };
}
let reg: Registry;
let flags: Flags;
beforeAll(async () => {
  reg = await loadRegistry();
  flags = (await import(pathToFileURL(join(ROOT, 'bin/cli/flags.mjs')).href)) as Flags;
});
afterAll(cleanupAll);

interface Base { domain: Registry['DOMAINS'][number]; verb: string; words: string[]; verbAt: number; spec: [string, boolean][] }

/** Every verb as its words alone: the probe without its flags. */
function bases(): Base[] {
  return probesOf(reg).map((p) => {
    const own = flags.flagsOf(p.domain, p.verb.verb);
    const words: string[] = [];
    const probe = p.argv.slice(1);
    for (let i = 0; i < probe.length; i++) {
      if (!probe[i].startsWith('--')) words.push(probe[i]);
      else if (own.get(probe[i].slice(2))) i++;
    }
    return { domain: reg.DOMAINS.find((d) => d.name === p.domain)!, verb: p.verb.verb, words, verbAt: p.scope === 'collection' ? 0 : 1, spec: [...own] };
  });
}

const VALUES = ['plain', '7', '-50', '', 'a b', '--force is wrong here', 'k=v', '{"a": 1}'];

/** Is `value`, written after a space at `gap`, one of the two forms that need `=`? */
function needsEquals(base: Base, name: string, value: string, gap: number): boolean {
  if (gap > base.verbAt) return false;
  return name === 'json' || (isVerb(base, value) && flags.flagsOf(base.domain.name, value).get(name) === false);
}
const isVerb = (base: Base, word: string) => [...base.domain.collection, ...base.domain.instance].some((v) => v.verb === word);

/** What is wrong with how `args` was read, or null. */
function misread(base: Base, args: string[], expected: Given): string | null {
  const got = flags.readCommand(base.domain, args);
  const right = !got.problem && got.verb?.verb === base.verb
    && JSON.stringify(got.words) === JSON.stringify(base.words)
    && JSON.stringify(Object.entries(got.flags ?? {}).sort()) === JSON.stringify(Object.entries(expected).sort());
  return right ? null : `cockpit ${base.domain.name} ${args.map((a) => (/^[\w:/.#=-]+$/.test(a) ? a : JSON.stringify(a))).join(' ')} → ${got.problem ?? `${got.verb?.verb ?? 'no verb'} ${JSON.stringify(got.words)} ${JSON.stringify(got.flags)}`}`;
}

const insert = (words: string[], gap: number, piece: string[]) => [...words.slice(0, gap), ...piece, ...words.slice(gap)];
const report = (wrong: string[], total: number) => ({ wrong: wrong.length, of: total, first: wrong.slice(0, 12) });

describe('CliReadsEveryCommandForm', () => {
  it('one flag: every verb × flag × form × value × position', () => {
    const wrong: string[] = [];
    let total = 0;
    for (const base of bases()) {
      const values = [...VALUES, ...[...base.domain.collection, ...base.domain.instance].map((v) => v.verb)];
      const check = (args: string[], expected: Given) => { total++; const w = misread(base, args, expected); if (w) wrong.push(w); };
      for (let gap = 0; gap <= base.words.length; gap++) {
        check(base.words, {});
        for (const [name, takesValue] of base.spec) {
          if (!takesValue || name === 'json') {
            // With a word after it, `fetch … --json` past the verb would be its PATH.
            if (!takesValue || gap <= base.verbAt || gap === base.words.length) check(insert(base.words, gap, [`--${name}`]), { [name]: true });
          }
          if (!takesValue) continue;
          for (const value of values) {
            check(insert(base.words, gap, [`--${name}=${value}`]), { [name]: value });
            if (!needsEquals(base, name, value, gap)) check(insert(base.words, gap, [`--${name}`, value]), { [name]: value });
          }
        }
      }
    }
    expect(total).toBeGreaterThan(10_000);
    expect(report(wrong, total)).toEqual({ wrong: 0, of: total, first: [] });
  }, 120_000);

  it('several flags at once, at mixed positions', () => {
    // Seeded, so a failure repeats.
    let seed = 20261222;
    const pick = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
    const wrong: string[] = [];
    let total = 0;
    for (const base of bases()) {
      for (let round = 0; round < 60; round++) {
        const expected: Given = {};
        const at: string[][] = Array.from({ length: base.words.length + 1 }, () => []);
        for (let n = 2 + pick(3); n > 0; n--) {
          const [name, takesValue] = base.spec[pick(base.spec.length)];
          if (name in expected) continue;
          const gap = pick(at.length);
          const value = VALUES[pick(VALUES.length)];
          if (!takesValue) { at[gap].push(`--${name}`); expected[name] = true; continue; }
          expected[name] = value;
          at[gap].push(...(pick(2) || needsEquals(base, name, value, gap) ? [`--${name}=${value}`] : [`--${name}`, value]));
        }
        const args = at.flatMap((piece, i) => (i < base.words.length ? [...piece, base.words[i]] : piece));
        total++;
        const w = misread(base, args, expected);
        if (w) wrong.push(w);
      }
    }
    expect(report(wrong, total)).toEqual({ wrong: 0, of: total, first: [] });
  }, 120_000);

  it('through the real entry: a flag before the verb sends the same request as after it', async () => {
    const sent = async (argv: string[]) => {
      const { port, hits } = await startStub();
      const r = await runCli(argv, { port });
      return { code: r.code, hits: hits.map((h) => `${h.method} ${h.url} ${h.body}`) };
    };
    for (const [before, after] of [
      [['browser', '--json', 'list'], ['browser', 'list', '--json']],
      [['browser', '--json', 'abcd', 'fill', 'e1#v1', 'x'], ['browser', 'abcd', 'fill', 'e1#v1', 'x', '--json']],
      [['browser', 'abcd', '--json', 'fill', 'e1#v1', 'x'], ['browser', 'abcd', 'fill', 'e1#v1', 'x', '--json']],
      [['browser', 'abcd', '--json', 'fetch', '/api/x'], ['browser', 'abcd', 'fetch', '/api/x', '--json']],
      [['browser', 'abcd', '--network', 'slow-3g', 'emulate'], ['browser', 'abcd', 'emulate', '--network', 'slow-3g']],
    ]) {
      const [a, b] = [await sent(before), await sent(after)];
      expect(b.hits.length, after.join(' ')).toBeGreaterThan(0);
      expect(a, before.join(' ')).toEqual(b);
    }
    const help = await runCli(['browser', '--json', 'click', '--help'], { port: 1 });
    expect(help.stdout).toContain('click');
    expect(help.stdout).toBe((await runCli(['browser', 'click', '--help'], { port: 1 })).stdout);
  }, 60_000);
});
