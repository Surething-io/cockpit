import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPACT_QUERY } from './layoutMode';

// "Is this window narrow?" has one answer, decided in one place (layoutMode.ts)
// with the same breakpoint boot.js uses to send a phone to /m. It used to be
// asked four ways — a matchMedia string here, `innerWidth < 768` there — each
// free to drift from the others and from the redirect.

const ROOT = join(__dirname, '../../../..');

describe('layout mode', () => {
  it('uses the breakpoint boot.js redirects narrow viewports to /m with', () => {
    const boot = readFileSync(join(ROOT, 'public/boot.js'), 'utf8');
    expect(boot).toContain(`matchMedia('${COMPACT_QUERY}')`);
  });

  it('no client code asks the width question itself', () => {
    const files = execFileSync('git', ['ls-files', 'packages'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('shared/ui/src/layoutMode.ts'));
    const raw = /innerWidth\s*(?:<|>|<=|>=)\s*\d{3,4}|\((?:max|min)-width:\s*\d+px\)/;
    const hits: string[] = [];
    for (const file of files) {
      readFileSync(join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
        if (raw.test(line)) hits.push(`${file}:${i + 1}`);
      });
    }
    expect(hits, `use useLayoutMode() / isCompactViewport():\n${hits.join('\n')}`).toEqual([]);
  });
});
