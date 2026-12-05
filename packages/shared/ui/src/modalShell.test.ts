import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MODAL_CARD_GRID_CLASS, MODAL_SHELL_CLASS, MODAL_SHELL_CLASS_IN_PROJECT } from './modalShell';

// The boards' width is a CSS expression in a Tailwind arbitrary class. These
// tests evaluate it at every viewport width instead of trusting it by eye: the
// old formula, `(100vw - 28rem) * 0.9`, is negative below 392px, so on a phone
// the board (the session browser — the way to open a project) collapsed to 0.

const REM = 14; // html { font-size: 14px } in globals.css
const GUTTER = 2 * REM; // mx-4 on both sides

/** Evaluate a Tailwind arbitrary length (calc / min / max, + - *, vw rem px) at a viewport width. */
function evaluate(expr: string, vw: number): number {
  const src = expr.replace(/_/g, ' ');
  let i = 0;
  const ws = () => { while (src[i] === ' ') i++; };
  const atom = (): number => {
    ws();
    for (const fn of ['calc', 'min', 'max']) {
      if (src.startsWith(`${fn}(`, i)) {
        i += fn.length + 1;
        const args = [sum()];
        ws();
        while (src[i] === ',') { i++; args.push(sum()); ws(); }
        if (src[i++] !== ')') throw new Error(`expected ) in ${src}`);
        return fn === 'min' ? Math.min(...args) : fn === 'max' ? Math.max(...args) : args[0];
      }
    }
    if (src[i] === '(') { i++; const v = sum(); ws(); i++; return v; }
    const m = /^(-?\d*\.?\d+)(vw|rem|px)?/.exec(src.slice(i));
    if (!m) throw new Error(`cannot parse at ${src.slice(i)}`);
    i += m[0].length;
    const n = Number(m[1]);
    return m[2] === 'vw' ? (n * vw) / 100 : m[2] === 'rem' ? n * REM : n;
  };
  const product = (): number => {
    let v = atom();
    for (ws(); src[i] === '*'; ws()) { i++; v *= atom(); }
    return v;
  };
  const sum = (): number => {
    let v = product();
    for (ws(); src[i] === '+' || src[i] === '-'; ws()) { const op = src[i++]; const r = product(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  return sum();
}

/** Rendered width of a board: w-full, capped by max-w, inside the mx-4 gutter. */
function boardWidth(shellClass: string, vw: number): number {
  const max = /max-w-\[([^\]]+)\]/.exec(shellClass)?.[1];
  if (!max) throw new Error('no max-w in shell class');
  return Math.max(0, Math.min(evaluate(max, vw), vw - GUTTER));
}

const shells = [
  { name: 'MODAL_SHELL_CLASS', cls: MODAL_SHELL_CLASS, sidebars: 28 },
  { name: 'MODAL_SHELL_CLASS_IN_PROJECT', cls: MODAL_SHELL_CLASS_IN_PROJECT, sidebars: 14 },
];

describe('board width', () => {
  for (const { name, cls, sidebars } of shells) {
    it(`${name}: usable and inside the viewport at every width`, () => {
      for (let vw = 320; vw <= 5120; vw += 10) {
        const w = boardWidth(cls, vw);
        expect(w, `${name} at ${vw}px`).toBeGreaterThanOrEqual(Math.min(vw - GUTTER, 30 * REM));
        expect(w, `${name} at ${vw}px`).toBeLessThanOrEqual(vw - GUTTER);
      }
    });

    it(`${name}: a wide screen keeps the sidebar-gap layout`, () => {
      // (window - sidebar gaps) * 90% — see the header of modalShell.ts.
      for (let vw = 1280; vw <= 5120; vw += 40) {
        expect(boardWidth(cls, vw), `${name} at ${vw}px`).toBeCloseTo((vw - sidebars * REM) * 0.9, 6);
      }
    });
  }

  it('the card grid never asks for a column wider than the board', () => {
    expect(MODAL_CARD_GRID_CLASS).toContain('minmax(min(320px,100%),1fr)');
  });

  it('every viewport-relative width anywhere is usable on a phone — not just the shared shells', () => {
    // The folder picker carried its own copy of the old formula and stayed 0px
    // wide after the shared shells were fixed. Any `max-w-[…100vw…]` in the
    // source is evaluated, wherever it was written.
    const root = join(__dirname, '../../../..');
    const files = execFileSync('git', ['ls-files', 'packages', 'src'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const broken: string[] = [];
    for (const file of files) {
      readFileSync(join(root, file), 'utf8').split('\n').forEach((line, i) => {
        for (const m of line.matchAll(/max-w-\[([^\]]*100vw[^\]]*)\]/g)) {
          for (let vw = 320; vw <= 5120; vw += 10) {
            const w = Math.max(0, Math.min(evaluate(m[1], vw), vw - GUTTER));
            if (w < Math.min(vw - GUTTER, 30 * REM)) { broken.push(`${file}:${i + 1} at ${vw}px → ${Math.round(w)}px`); break; }
          }
        }
      });
    }
    expect(broken, broken.join('\n')).toEqual([]);
  });
});
