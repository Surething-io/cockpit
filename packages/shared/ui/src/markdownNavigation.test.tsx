// Markdown is written by models and by whoever wrote the file being previewed, and its raw
// HTML is rendered. None of it may move the window it is shown in: that window is the
// whole workspace, or a whole project with its chat, files and terminals.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from './MarkdownRenderer';

const html = (content: string) => renderToStaticMarkup(<MarkdownRenderer content={content} isDark={false} />);

describe('markdown never navigates the window it is in', () => {
  it.each(['_self', '_top', '_parent', 'x', ''])('a link that asks for target "%s" opens a new tab', (target) => {
    for (const out of [html(`<a href="/x" target="${target}" rel="opener">a</a>`), html(`<map><area href="/x" target="${target}"></map>`)]) {
      expect(out.match(/target="[^"]*"/g)).toEqual(['target="_blank"']);
      expect(out).toContain('rel="noopener noreferrer"');
    }
  });

  it('a page redirect or base address is dropped, wherever it stands', () => {
    for (const tag of ['<meta http-equiv="refresh" content="0;url=/x">', '<base href="/x" target="_top">']) {
      expect(html(`before\n\n${tag}\n\nafter`)).not.toMatch(/<(meta|base)/);
      expect(html(`<div>${tag} text</div>`)).not.toMatch(/<(meta|base)/);
    }
  });

  it('a form shows its content and submits nothing', () => {
    const out = html('<form action="/x" target="_top"><input name="q"><button formaction="/y" formtarget="_top">go</button></form>');
    expect(out).not.toMatch(/<form|\/x/);
    expect(out).toContain('go</button>');
  });

  it('ordinary links and html stay as they were', () => {
    expect(html('[a](/x)')).toMatch(/<a class="[^"]+" href="\/x" target="_blank"/);
    expect(html('<details><summary>s</summary>t</details>')).toContain('<details><summary>s</summary>');
  });
});
