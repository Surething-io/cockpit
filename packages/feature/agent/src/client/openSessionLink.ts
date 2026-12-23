import { publishTopic } from '@cockpit/effect-react';
import { Topics, type OpenProjectPayload } from '@cockpit/effect-services';
import type { SessionLinkTarget } from '@cockpit/shared-utils/sessionLink';
import { mobileSessionPath } from './mobile/mobileRoute';

export interface OpenSessionLinkDeps {
  /** A Workspace takes OpenProject here: this window is one, or a project pane inside one. */
  hasWorkspace: () => boolean;
  /** On the /m phone UI, whose own deep link opens a session without leaving it. */
  isMobile: () => boolean;
  publishOpenProject: (msg: OpenProjectPayload) => void;
  navigate: (href: string) => void;
}

const browserDeps: OpenSessionLinkDeps = {
  // In the Workspace's own window the bus posts to `window.parent`, which is that same window.
  hasWorkspace: () => window.parent !== window || window.location.pathname === '/',
  isMobile: () => window.location.pathname === '/m',
  publishOpenProject: (msg) => publishTopic(Topics.OpenProject, msg),
  navigate: (href) => window.location.assign(href),
};

/**
 * Open a Cockpit session link from inside a chat message.
 *
 * With a Workspace, the link goes to it over IframeBus as OpenProject — with
 * switchToAgent, so the target project's chat panel comes to front even if it was
 * showing Explorer/Console. A chat is not always in a project's iframe: the assistant
 * popup and the Workspace's modals are in its own window, where navigating would
 * replace the whole workspace with one project.
 * On /m the link is rewritten to /m's own deep link — the /project route it
 * names is the desktop UI, which would drop the phone out of /m. On a standalone
 * /project page the link is a real route (carrying view=agent), so just navigate
 * to it.
 */
export function openSessionLink(
  target: SessionLinkTarget,
  href: string,
  deps: OpenSessionLinkDeps = browserDeps,
): void {
  if (deps.hasWorkspace()) {
    deps.publishOpenProject({ cwd: target.cwd, sessionId: target.sessionId, switchToAgent: true });
    return;
  }
  deps.navigate(deps.isMobile() ? mobileSessionPath(target.cwd, target.sessionId) : href);
}
