import { publishTopic } from '@cockpit/effect-react';
import { Topics, type OpenProjectPayload } from '@cockpit/effect-services';
import type { SessionLinkTarget } from '@cockpit/shared-utils/sessionLink';
import { mobileSessionPath } from './mobile/mobileRoute';

export interface OpenSessionLinkDeps {
  isFramed: () => boolean;
  /** On the /m phone UI, whose own deep link opens a session without leaving it. */
  isMobile: () => boolean;
  publishOpenProject: (msg: OpenProjectPayload) => void;
  navigate: (href: string) => void;
}

const browserDeps: OpenSessionLinkDeps = {
  isFramed: () => window.parent !== window,
  isMobile: () => window.location.pathname === '/m',
  publishOpenProject: (msg) => publishTopic(Topics.OpenProject, msg),
  navigate: (href) => window.location.assign(href),
};

/**
 * Open a Cockpit session link from inside a chat message.
 *
 * Inside the workspace every project is an iframe, so the link goes to the parent
 * Workspace over IframeBus as OpenProject — with switchToAgent, so the target
 * project's chat panel comes to front even if it was showing Explorer/Console.
 * On /m the link is rewritten to /m's own deep link — the /project route it
 * names is the desktop UI, which would drop the phone out of /m. Elsewhere
 * outside an iframe (standalone /project page) the link is a real route
 * (carrying view=agent), so just navigate to it.
 */
export function openSessionLink(
  target: SessionLinkTarget,
  href: string,
  deps: OpenSessionLinkDeps = browserDeps,
): void {
  if (deps.isFramed()) {
    deps.publishOpenProject({ cwd: target.cwd, sessionId: target.sessionId, switchToAgent: true });
    return;
  }
  deps.navigate(deps.isMobile() ? mobileSessionPath(target.cwd, target.sessionId) : href);
}
