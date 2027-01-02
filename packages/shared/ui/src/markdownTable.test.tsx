import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkdownRenderer } from './MarkdownRenderer';

it('keeps short table cells on one line and gives longer ones room to wrap', () => {
  const out = renderToStaticMarkup(<MarkdownRenderer isDark={false} content={[
    '| 指标 | 1 月 1 日 | 注册即受限转发 |', '|---|--:|---|',
    '| 注册当日受限 | **59/188** · 31.38% | `a` |',
  ].join('\n')} />);
  const cells = [...out.matchAll(/<(?:td|th) class="([^"]*)"[^>]*>(.*?)<\/(?:td|th)>/g)]
    .map(([, classes, html]) => [html.replace(/<[^>]+>/g, ''), /whitespace-nowrap|min-w-32/.exec(classes)?.[0]]);
  expect(cells).toEqual([
    ['指标', 'whitespace-nowrap'], ['1 月 1 日', 'whitespace-nowrap'], ['注册即受限转发', 'min-w-32'],
    ['注册当日受限', 'whitespace-nowrap'], ['59/188 · 31.38%', 'min-w-32'], ['a', 'whitespace-nowrap'],
  ]);
  expect(out).toContain('text-align:right');
});
