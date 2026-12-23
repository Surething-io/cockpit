import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThemeProvider } from '@cockpit/shared-ui';
import { MobileSessionList } from './MobileSessionList';
import { mobileSessionPath } from './mobileRoute';
import type { GlobalSession } from '../GlobalSessionMonitor';
import type { AssistantState } from '../../shared/assistant';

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

describe('the assistant row', () => {
  const live = (status: string) => [{ cwd: '/work/a', sessionId: 's-1', title: 'Helper', status, lastActive: 1 }] as unknown as GlobalSession[];
  const render = (initialAssistant?: AssistantState, sessions: GlobalSession[] = []) => renderToStaticMarkup(
    <ThemeProvider><MobileSessionList onOpen={() => {}} onUseDesktop={() => {}} sessions={sessions} now={10} initialAssistant={initialAssistant} /></ThemeProvider>,
  );
  const session = { cwd: '/work/a', sessionId: 's-1' };

  it('is there only while a session is marked, and opens that session', () => {
    expect(render()).not.toContain('data-session-row');
    expect(render({ session: null, asking: false })).not.toContain('data-session-row');
    // Also when the session is too old for the list below it.
    const html = render({ session, asking: false });
    expect(html).toContain(`href="${mobileSessionPath('/work/a', 's-1').replace(/&/g, '&amp;')}"`);
    expect(html).toContain('assistant.title');
  });

  it('is not listed a second time among the recent sessions', () => {
    const other = { ...live('normal')[0], sessionId: 's-2' };
    const rows = (html: string) => html.match(/data-session-row/g)?.length;
    expect(rows(render({ session, asking: false }, [...live('normal'), other]))).toBe(2);
    expect(rows(render(undefined, [...live('normal'), other]))).toBe(2);
  });

  it('stands above the scrolling list', () => {
    const html = render({ session, asking: false }, live('normal'));
    expect(html.indexOf('assistant.title')).toBeLessThan(html.indexOf('overflow-y-auto'));
  });

  it.each([
    ['its question, even while it runs', true, 'loading', 'asking'],
    ['its run', false, 'loading', 'running'],
    ['a reply not seen', false, 'unread', 'unread'],
    ['nothing', false, 'normal', null],
  ])('shows %s', (_name, asking, status, shown) => {
    const html = render({ session, asking }, live(status));
    for (const key of ['asking', 'running', 'unread']) expect(html.includes(`assistant.${key}`), key).toBe(key === shown);
  });
});
