import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Viewport heights use dynamic units (dvh), never vh / h-screen.
//
// On a phone, 100vh is the viewport with the browser's toolbars HIDDEN, so a
// root that is h-screen — or a dialog that is max-h-[90vh] — runs under the
// address / tool bar while it is showing: the bottom of the page (the
// composer, a dialog's buttons) is out of reach. dvh tracks the visible
// viewport; on a desktop browser it equals vh. Inside a project iframe both
// resolve against the iframe, so nothing changes there.

const ROOT = join(__dirname, '../../../..');
const files = execFileSync('git', ['ls-files', 'packages', 'src'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f));

const STATIC_VH = /(?<![a-z])(\d+(?:\.\d+)?)vh(?![a-z])|\b(?:min-|max-)?h-screen\b/g;

describe('viewport height units', () => {
  it('no source sizes anything by vh or h-screen', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const match of line.matchAll(STATIC_VH)) offenders.push(`${file}:${i + 1}  ${match[0]}`);
      });
    }
    expect(offenders, `use dvh / h-dvh instead:\n${offenders.join('\n')}`).toEqual([]);
  });
});
