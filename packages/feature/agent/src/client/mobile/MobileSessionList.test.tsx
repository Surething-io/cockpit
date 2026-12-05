import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThemeProvider } from '@cockpit/shared-ui';
import { MobileSessionList } from './MobileSessionList';
import { mobileSessionPath } from './mobileRoute';
import type { GlobalSession } from '../GlobalSessionMonitor';

// /m paints this list from the server-rendered HTML, a second or more before
// the page's JS can handle a tap — and a tap on a plain button in that window
// is simply lost. So every row must work as HTML alone: a real link to the
// session's deep link, which MobileApp opens directly.
describe('MobileSessionList rows are links before hydration', () => {
  const sessions = [
    { cwd: '/work/a b', sessionId: 's-1', title: 'First', status: 'normal', lastActive: 1 },
    { cwd: '/work/c&d', sessionId: 's-2', title: 'Second', status: 'loading', lastActive: 2 },
  ] as unknown as GlobalSession[];

  it('renders every recent session as an <a> to its /m deep link', () => {
    const html = renderToStaticMarkup(
      <ThemeProvider><MobileSessionList onOpen={() => {}} onUseDesktop={() => {}} sessions={sessions} now={10} /></ThemeProvider>,
    );
    for (const s of sessions) {
      const href = mobileSessionPath(s.cwd, s.sessionId).replace(/&/g, '&amp;');
      expect(html).toContain(`href="${href}"`);
    }
    const rows = html.match(/<a [^>]*data-session-row[^>]*>/g) ?? [];
    expect(rows).toHaveLength(sessions.length);
  });

  it('builds the deep link the route reads back', () => {
    const path = mobileSessionPath('/work/c&d', 's-2');
    const params = new URL(path, 'http://x').searchParams;
    expect(new URL(path, 'http://x').pathname).toBe('/m');
    expect(params.get('cwd')).toBe('/work/c&d');
    expect(params.get('sessionId')).toBe('s-2');
  });
});
