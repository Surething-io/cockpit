import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every hover-only reveal declares what it does on a touch screen.
//
// Tailwind v4 gates `hover:` / `group-hover:` behind `(hover: hover)`, so on a
// phone or tablet anything revealed only by hover is simply never shown — tab
// close buttons, message actions, row menus were unreachable. The answer is
// not "always show everything on touch" (a hover preview shown permanently
// covers content), so the rule is that each reveal says which: `touch:` (the
// variant defined in globals.css, `@media (hover: none)`) either shows it
// (`touch:opacity-100`, `touch:flex`) or keeps it hidden on purpose
// (`touch:opacity-0`, `touch:hidden`). One variant, one definition: raw
// `[@media(hover:none)]` is not used.

const ROOT = join(__dirname, '../../../..');
const files = execFileSync('git', ['ls-files', 'packages', 'src'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));

const REVEAL = /group-hover(?:\/[\w-]+)?:(?:opacity-100|visible|block|flex|inline-flex|inline|pointer-events-auto)/;
const HIDDEN = /(?:^|[\s'"`])(?:opacity-0|invisible|hidden|pointer-events-none)(?=[\s'"`]|$)/;

function scan(test: (line: string) => boolean): string[] {
  const hits: string[] = [];
  for (const file of files) {
    readFileSync(join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
      if (test(line)) hits.push(`${file}:${i + 1}`);
    });
  }
  return hits;
}

describe('hover-only reveals on touch screens', () => {
  it('each one states its touch behaviour with a touch: class', () => {
    const missing = scan((line) => REVEAL.test(line) && HIDDEN.test(line) && !/\btouch:/.test(line));
    expect(missing, `add touch:<show> or touch:<keep hidden>:\n${missing.join('\n')}`).toEqual([]);
  });

  it('drag-to-resize handles are hidden on touch (5px is not a finger target)', () => {
    const shown = scan((line) => /cursor-(?:col|row)-resize/.test(line) && !/\btouch:hidden\b/.test(line));
    expect(shown, `add touch:hidden:\n${shown.join('\n')}`).toEqual([]);
  });

  it('touch screens are detected in one place (the touch: variant)', () => {
    const raw = scan((line) => line.includes('[@media(hover:none)]'));
    expect(raw, `use the touch: variant:\n${raw.join('\n')}`).toEqual([]);
  });
});
