/**
 * Constraint: DocsTranslationsInStep.
 *
 * Every docs page exists in English and Chinese with the same sequence of section
 * levels. Why: a section added to one language only goes unnoticed, and readers of the
 * other language miss its setup steps and warnings.
 */
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const DOCS = join(__dirname, '..', 'website', 'content', 'docs');
const pages = [...new Set(
  (readdirSync(DOCS, { recursive: true }) as string[])
    .filter((name) => /\.(en|zh)\.md$/.test(name))
    .map((name) => name.replace(/\.(en|zh)\.md$/, '')),
)];

function sectionLevels(markdown: string): string[] {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, '');
  return [...prose.matchAll(/^(#{1,6}) /gm)].map(([, level]) => level);
}
const levelsOf = (file: string): string[] =>
  existsSync(file) ? sectionLevels(readFileSync(file, 'utf8')) : ['missing file'];

describe('DocsTranslationsInStep', () => {
  it('finds the docs pages', () => { expect(pages.length).toBeGreaterThan(0); });

  it('sees headings of every level, but not comments in code blocks', () => {
    expect(sectionLevels('# a\n## b\n```bash\n# comment\n```\n### c\n#### d\n##### e\n###### f\n'))
      .toEqual(['#', '##', '###', '####', '#####', '######']);
  });

  it.each(pages)('%s', (page) => {
    expect(levelsOf(join(DOCS, `${page}.zh.md`))).toEqual(levelsOf(join(DOCS, `${page}.en.md`)));
  });
});
