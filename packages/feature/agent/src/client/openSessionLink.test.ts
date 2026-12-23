import { afterEach, describe, it, expect, vi } from 'vitest';
import { publishTopic } from '@cockpit/effect-react';
import { openSessionLink, type OpenSessionLinkDeps } from './openSessionLink';

vi.mock('@cockpit/effect-react', () => ({ publishTopic: vi.fn() }));

const target = { cwd: '/Users/me/proj', sessionId: 's-1' };
const href = '/project?cwd=%2FUsers%2Fka%2Fproj&sessionId=s-1&view=agent';

const deps = (workspace: boolean, mobile = false) => ({
  hasWorkspace: () => workspace,
  isMobile: () => mobile,
  publishOpenProject: vi.fn(),
  navigate: vi.fn(),
}) satisfies OpenSessionLinkDeps;

describe('openSessionLink', () => {
  it('publishes OpenProject over IframeBus with switchToAgent when there is a workspace', () => {
    const d = deps(true);
    openSessionLink(target, href, d);
    expect(d.publishOpenProject).toHaveBeenCalledWith({ cwd: '/Users/me/proj', sessionId: 's-1', switchToAgent: true });
    expect(d.navigate).not.toHaveBeenCalled();
  });

  it('navigates to the link when there is none', () => {
    const d = deps(false);
    openSessionLink(target, href, d);
    expect(d.navigate).toHaveBeenCalledWith(href);
    expect(d.publishOpenProject).not.toHaveBeenCalled();
  });

  it('stays inside /m by navigating to its own session deep link', () => {
    const d = deps(false, true);
    openSessionLink(target, href, d);
    expect(d.navigate).toHaveBeenCalledWith('/m?cwd=%2FUsers%2Fme%2Fproj&sessionId=s-1');
  });

  // The page each window shows decides who opens the link.
  describe('where the chat is', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.mocked(publishTopic).mockClear(); });
    it.each([
      ['a project pane', '/project', true, null],
      ["the workspace's own window: the assistant popup, its modals", '/', false, null],
      ['a standalone project page', '/project', false, href],
      ['the phone UI', '/m', false, '/m?cwd=%2FUsers%2Fme%2Fproj&sessionId=s-1'],
    ])('%s', (_name, pathname, framed, navigatesTo) => {
      const assign = vi.fn();
      const win: Record<string, unknown> = { location: { pathname, assign } };
      win.parent = framed ? {} : win;
      vi.stubGlobal('window', win);
      openSessionLink(target, href);
      expect(assign.mock.calls).toEqual(navigatesTo ? [[navigatesTo]] : []);
      expect(publishTopic).toHaveBeenCalledTimes(navigatesTo ? 0 : 1);
    });
  });
});
