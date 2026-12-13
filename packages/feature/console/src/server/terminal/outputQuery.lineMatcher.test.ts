/**
 * `wait --pattern` must not depend on how the output happened to be chunked:
 * for every way of cutting the same stream into pieces, the matcher reports
 * the same line as matching the whole stream at once.
 */
import { describe, it, expect } from 'vitest';
import { createLineMatcher } from './outputQuery';

/**
 * Feed `chunks` in order, no pause in between; once the stream goes quiet,
 * flush. The first match, or null.
 */
function run(re: RegExp, chunks: string[]): string | null {
  const m = createLineMatcher(re);
  for (const c of chunks) {
    const hit = m.push(c);
    if (hit !== null) return hit;
  }
  return m.flush();
}

/** Every 2- and 3-way split of `s` (all cut positions). */
function splits(s: string): string[][] {
  const out: string[][] = [[s]];
  for (let i = 1; i < s.length; i++) {
    out.push([s.slice(0, i), s.slice(i)]);
    for (let j = i + 1; j < s.length; j++) out.push([s.slice(0, i), s.slice(i, j), s.slice(j)]);
  }
  return out;
}

describe('createLineMatcher', () => {
  const cases: Array<{ name: string; stream: string; re: RegExp; want: string | null }> = [
    { name: 'plain line', stream: 'boot\nReady in 2s\n', re: /Ready in \d+s/, want: 'Ready in 2s' },
    { name: 'coloured line', stream: 'x\n\x1b[32mReady\x1b[0m in 2s\r\n', re: /^Ready in 2s$/, want: 'Ready in 2s' },
    { name: 'progress overwrite', stream: '10%\r50%\r100% done\n', re: /^100% done$/, want: '100% done' },
    // Matched at the pause, not mid-stream.
    { name: 'prompt without newline', stream: 'log\nContinue? [y/N] ', re: /Continue\?/, want: 'Continue? [y/N] ' },
    { name: 'no match', stream: 'alpha\nbeta\n', re: /gamma/, want: null },
    // Anchored pattern must not match a fragment of a longer line.
    { name: 'anchored, whole line only', stream: 'Ready-ish\n', re: /^Ready$/, want: null },
  ];

  for (const c of cases) {
    it(`${c.name}: same answer for every chunking`, () => {
      for (const chunks of splits(c.stream)) {
        expect(run(c.re, chunks), JSON.stringify(chunks)).toBe(c.want);
      }
    });
  }

  it('a fragment mid-stream is not matched before the pause', () => {
    const m = createLineMatcher(/^Ready$/);
    expect(m.push('Ready')).toBeNull();
    expect(m.push('-ish\n')).toBeNull();
    expect(m.flush()).toBeNull();
  });

  it('bounds the carried-over partial line', () => {
    const m = createLineMatcher(/END$/);
    for (let i = 0; i < 100; i++) expect(m.push('x'.repeat(10_000))).toBeNull();
    expect(m.push('END\n')?.length).toBe(64 * 1024 + 3);
  });
});
