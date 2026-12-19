import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { markdownUrlTransform } from './markdownUrlTransform';

const render = (md: string) => renderToStaticMarkup(createElement(ReactMarkdown, { urlTransform: markdownUrlTransform }, md));

describe('markdownUrlTransform', () => {
  it('keeps a file:// link so the click can open the file instead of reloading the page', () => {
    expect(render('[plan.md](file:///Users/me/.gemini/brain/x/plan.md)')).toContain('href="file:///Users/me/.gemini/brain/x/plan.md"');
  });

  it('still drops unsafe protocols and keeps the default for everything else', () => {
    expect(render('[x](javascript:alert(1))')).toContain('href=""');
    expect(render('[x](https://example.com/a)')).toContain('href="https://example.com/a"');
    expect(render('[x](./docs/a.md)')).toContain('href="./docs/a.md"');
  });

  it('does not let file: through on images', () => {
    expect(render('![a](file:///tmp/a.png)')).not.toContain('file:');
  });
});
