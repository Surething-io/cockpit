import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from './MarkdownRenderer';
import { htmlPathHref } from './markdownHtmlPaths';

const hrefs = (content: string, linkHtmlPaths = true, isStreaming = false) =>
  [...renderToStaticMarkup(<MarkdownRenderer content={content} isDark={false} linkHtmlPaths={linkHtmlPaths} isStreaming={isStreaming} />)
    .matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe('local html paths in a reply', () => {
  it.each([
    ['/work/map/index.html', 'file:///work/map/index.html'],
    ['/work/My Docs/a#1.htm', 'file:///work/My%20Docs/a%231.htm'],
    ['~/map/index.html', '~/map/index.html'],
    ['C:\\work\\a.html', 'file:///C:/work/a.html'],
    ['docs/a.html', 'docs/a.html'],
    ['../map/index.html', '../map/index.html'],
    ['/work/map/index.html#t/structure', 'file:///work/map/index.html#t/structure'],
    ['~/a#1.html#t', '~/a%231.html#t'],
    ['docs/a.html#x.html', 'docs/a.html#x.html'],
  ])('links the code span %s', (path, href) => {
    expect(htmlPathHref(path)).toBe(href);
    expect(hrefs(`see: \`${path}\``)).toEqual([href]);
  });

  it.each([
    'index.html', '.html', '/x/.html', 'docs/*.html', '/x/{name}.html', '<dir>/a.html', 'https://a.com/b.html',
    '//a.com/b.html', '/x/a.html:12', '/x/a.html.bak', '/html docs/a.html', '/bin/open /x/a.html', 'open docs/a.html',
  ])('leaves the code span %s alone', (code) => {
    expect(htmlPathHref(code)).toBeNull();
  });

  it('links a bare rooted path, up to the punctuation or CJK text around it', () => {
    expect(hrefs('打开/work/a.html看看，或（~/b.html）。 Then /work/c.html.')).toEqual(['file:///work/a.html', '~/b.html', 'file:///work/c.html']);
    expect(hrefs('/work/a.html#t/structure看看 /work/b.html#x. /work/c.html#')).toEqual(['file:///work/a.html#t/structure', 'file:///work/b.html#x', 'file:///work/c.html']);
    expect(hrefs('**/work/a.html**')).toEqual(['file:///work/a.html']);
  });

  it('leaves relative paths, remote paths and other files in prose alone', () => {
    expect(hrefs('docs/a.html ./a.html host:/x/a.html /x/a.html.bak /x/a.ts host.com/x/a.html')).toEqual([]);
  });

  it('leaves URLs, existing links and fenced blocks as they are', () => {
    expect(hrefs('https://a.com/b.html')).toEqual(['https://a.com/b.html']);
    expect(hrefs('[**`/x/a.html`**](https://a.com)')).toEqual(['https://a.com']);
    expect(hrefs('```\n/x/a.html\n```')).toEqual([]);
  });

  it('works on the finished lines of a streaming reply, and only when the host asks', () => {
    expect(hrefs('`/x/a.html`\nmore', true, true)).toEqual(['file:///x/a.html']);
    expect(hrefs('`/x/a.html` /x/b.html', false)).toEqual([]);
  });
});
