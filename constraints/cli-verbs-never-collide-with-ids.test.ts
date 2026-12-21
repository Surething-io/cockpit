/**
 * Constraint: CliVerbsNeverCollideWithIds (invariant, property over the whole
 * id space, L2) — PDR-0004 / ADR-0005.
 *
 * Grammar: `cockpit <domain> <collection-verb> …` | `cockpit <domain> <id> <instance-verb> …`.
 * The second word is read as a verb when it is one, so an id that equals a
 * collection verb could never be addressed. Therefore:
 *   - a collection verb never matches its domain's id shape, unless it is a
 *     reserved short id;
 *   - every 4-letter lowercase collection verb, in any domain, is a reserved
 *     short id;
 *   - `toShortId` never returns a reserved id, for any input — checked on a
 *     preimage of every reserved word under the raw CRC mapping, which is
 *     exactly the input the unguarded mapping would have sent there.
 *
 * Why: bubble ids are 4 letters a–z from a CRC of the bubble's full id, and
 * `cockpit browser open` / `tabs` / `terminal list` already share that space:
 * a bubble whose id came out as `open` was unreachable from the CLI.
 */
import { describe, expect, it } from 'vitest';
import * as shortId from '../packages/shared/utils/src/shortId';
import { loadRegistry } from './cliHarness';

const SHORT_ID = /^[a-z]{4}$/;

/** The mapping before any guard: CRC32 → 4 base-26 letters. */
function rawShortId(fullId: string): string {
  let val = shortId.crc32(fullId);
  let id = '';
  for (let i = 0; i < 4; i++) { id += String.fromCharCode(97 + (val % 26)); val = Math.floor(val / 26); }
  return id;
}

function preimageOf(word: string): string {
  for (let i = 0; i < 20_000_000; i++) {
    const candidate = `probe-${i}`;
    if (rawShortId(candidate) === word) return candidate;
  }
  throw new Error(`no preimage for ${word} within the search bound`);
}

describe('CliVerbsNeverCollideWithIds', () => {
  const reserved = (shortId as { RESERVED_SHORT_IDS?: ReadonlySet<string> | readonly string[] }).RESERVED_SHORT_IDS;
  const reservedSet = new Set<string>(reserved ? [...reserved] : []);

  it('shortId exports the reserved set', () => {
    expect(reserved, 'RESERVED_SHORT_IDS is not exported from shortId.ts').toBeDefined();
  });

  it('no collection verb can be read as an id of its domain', async () => {
    const reg = await loadRegistry();
    const clashes: string[] = [];
    for (const d of reg.DOMAINS) {
      if (!d.idPattern) continue;
      for (const v of d.collection) {
        if (d.idPattern.test(v.verb) && !reservedSet.has(v.verb)) clashes.push(`${d.name} ${v.verb}`);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('every 4-letter collection verb, in any domain, is reserved', async () => {
    const reg = await loadRegistry();
    const missing = reg.DOMAINS.flatMap((d) => d.collection.map((v) => v.verb))
      .filter((v) => SHORT_ID.test(v) && !reservedSet.has(v));
    expect([...new Set(missing)]).toEqual([]);
  });

  it('toShortId never returns a reserved id, and stays a deterministic 4-letter id', () => {
    expect(reservedSet.size, 'nothing reserved to check').toBeGreaterThan(0);
    for (const word of reservedSet) {
      const input = preimageOf(word);
      const id = shortId.toShortId(input);
      expect(reservedSet.has(id), `${input} → ${id}`).toBe(false);
      expect(id).toMatch(SHORT_ID);
      expect(shortId.toShortId(input)).toBe(id);
    }
  }, 120_000);

  it('ids that were never reserved keep their old value', () => {
    for (let i = 0; i < 2000; i++) {
      const input = `stable-${i}`;
      const raw = rawShortId(input);
      if (!reservedSet.has(raw)) expect(shortId.toShortId(input)).toBe(raw);
    }
  });
});
