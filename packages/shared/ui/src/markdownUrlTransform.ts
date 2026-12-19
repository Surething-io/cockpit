import { defaultUrlTransform } from 'react-markdown';

/**
 * react-markdown's default transform blanks every href outside http/https/mailto/xmpp.
 * Agents link local files as `file://` URLs (Antigravity does it for every file it names),
 * and a blanked href makes the click reload the page. Keep `file:` on links only — the host's
 * onLinkClick opens them in Cockpit — and leave every other URL to the default.
 */
export function markdownUrlTransform(url: string, key: string): string {
  if (key === 'href' && /^file:/i.test(url)) return url;
  return defaultUrlTransform(url);
}
