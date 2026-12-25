/**
 * Constraint: UiValuesComeFromTokens (architecture rule, L1 static).
 *
 * Colours, font sizes and radii come from the tokens in src/app/globals.css. The ones written
 * by hand before this rule are counted per file in scripts/ui-values-baseline.json; a file may
 * hold fewer, never more.
 *
 * Why: the tokens existed and nothing checked them, so 8-11px sizes were typed some 260 times,
 * and classes such as `bg-amber-3` named steps that no token defines and painted nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASELINE_FILE, TOKENS_FILE, beyondBaseline, describeHit, paletteTokens, scan, scanText } from '../scripts/check-ui-values.mjs';

const ROOT = join(__dirname, '..');
const palette = paletteTokens(readFileSync(join(ROOT, TOKENS_FILE), 'utf8'));
const values = (code: string, path = 'a.tsx') => scanText(code, path, palette).map((h: { value: string }) => h.value);

describe('UiValuesComeFromTokens', () => {
  it('no file holds more hand-written values than recorded', () => {
    const added = beyondBaseline(scan(ROOT), JSON.parse(readFileSync(join(ROOT, BASELINE_FILE), 'utf8')));
    expect(added.map(describeHit), `use a token from ${TOKENS_FILE} (docs/UI.md)`).toEqual([]);
  });

  it('sees every way of writing one', () => {
    expect(values('<p className="text-[11px] rounded-[4px] bg-[#fff]" />')).toEqual(['11px', '4px', '#fff']);
    expect(values('<p style={{ color: "red", fontSize: 13, background: `rgba(0,0,0,.1)` }} />')).toEqual(['red', '13px', 'rgba(']);
    expect(values('.a { border: 1px solid red; border-radius: 6px }', 'a.css')).toEqual(['red', '6px']);
  });

  it('a palette class counts unless the tokens define that step', () => {
    expect(values('"text-red-11 bg-teal-9/15"')).toEqual([]);
    expect(values('"bg-amber-3 text-purple-11 bg-red-500 text-white"')).toEqual(['bg-amber-3', 'text-purple-11', 'bg-red-500', 'text-white']);
  });

  it('an exception needs a reason', () => {
    expect(values('const c = "#fff"; // ui-check-ignore: the brand colour of a file type')).toEqual([]);
    expect(values('const c = "#fff"; // ui-check-ignore:')).toEqual(['#fff']);
  });

  it('is not fooled by comments, anchors or a value that follows a token', () => {
    expect(values('// see #166\n<a href="#abc">red</a>')).toEqual([]);
    expect(values('.a { border-radius: calc(var(--radius) - 1px); color: hsl(var(--red-9)) }', 'a.css')).toEqual([]);
  });
});
