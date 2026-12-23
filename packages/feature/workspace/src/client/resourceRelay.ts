import { notifyBotsChanged, notifyCommentsChanged, notifySkillsChanged } from '@cockpit/shared-api';
import { notifyHtmlAppsChanged } from '@cockpit/feature-explorer';
import { changedResource, type SharedResource } from '@cockpit/shared-utils/resourceChange';

const NOTIFY: Record<SharedResource, () => void> = {
  bots: notifyBotsChanged,
  skills: notifySkillsChanged,
  'html-apps': notifyHtmlAppsChanged,
  comments: notifyCommentsChanged,
};

/**
 * Hand a change the server reports on to every frame of this browser, over the channel its
 * own changes already use. Returns whether the message was one.
 */
export function relayResourceChange(message: unknown): boolean {
  const resource = changedResource(message);
  if (!resource || !Object.hasOwn(NOTIFY, resource)) return false;
  NOTIFY[resource]();
  return true;
}

/** After the feed was down: any of them may have changed unheard. */
export function relayAllResources(): void {
  for (const notify of Object.values(NOTIFY)) notify();
}
