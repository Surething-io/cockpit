// The list of computers the app shows, as plain data: reading an open link,
// ordering, and what the rail says about each. No Electron here, so all of it is
// unit-testable; windows and requests are main.mjs's.
//
// A machine is { id, name, local }, { id, name, origin } or, for any other web app, { id, name,
// origin, url }: one with a `url` is not a Cockpit and gets nothing but its own page loaded
// (docs/xdr/pdr/PDR-0015). The computer the app
// runs on is one of the list, not required (docs/xdr/pdr/PDR-0015). Tokens are
// never part of it: signing in leaves a cookie in that machine's own session.

export const LOCAL_ID = 'local';

/**
 * What "Copy open link" gives (…/m?token=…, or a bare address). The path is
 * dropped: it is the phone page's. Null when it is not an http(s) address.
 */
export function parseOpenLink(text) {
  let url;
  try {
    url = new URL(String(text ?? '').trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) return null;
  return { origin: url.origin, host: url.host, token: url.searchParams.get('token') || null, name: nameOfHost(url.hostname) };
}

/** The same text as the address of some other web app: all of it counts. Only for what parseOpenLink accepts. */
export function siteOfLink(text) {
  const url = new URL(String(text).trim());
  return { origin: url.origin, url: url.href, name: url.hostname.replace(/^www\./, '') };
}

/**
 * What GET /api/health says about the address of a link: a Cockpit's `health`, the `error` of a
 * Cockpit that does not let us in, or null for anything else, which may be another web app. Only
 * Cockpit's own words count as its refusal: other apps answer 401 there too.
 */
export function readHealth(status, text) {
  if (status === 401 && text.includes('append ?token=<token>')) return { error: 'linkDenied' };
  if (status === 429 && text.includes('too many incorrect tokens')) return { error: 'linkBlocked' };
  if (status !== 200) return null;
  try {
    const health = JSON.parse(text);
    return health?.app === 'cockpit' ? { health } : null;
  } catch {
    return null;
  }
}

/** `studio.tail1234.ts.net` → `studio`; an IP address stays whole. */
function nameOfHost(hostname) {
  return /^[\d.]+$/.test(hostname) || hostname.startsWith('[') ? hostname : hostname.split('.')[0];
}

/** The saved list, without entries that cannot be used. Null: never saved, a first start. */
export function savedMachines(raw) {
  if (!Array.isArray(raw)) return null;
  const seen = new Set();
  return raw.filter((m) => {
    const usable = m && typeof m.id === 'string' && !seen.has(m.id) && (m.id === LOCAL_ID || (parseOpenLink(m.origin)?.origin === m.origin
      && (m.url === undefined || parseOpenLink(m.url)?.origin === m.origin)));
    if (usable) seen.add(m.id);
    return usable;
  }).map((m) => ({
    id: m.id,
    name: typeof m.name === 'string' ? m.name : '',
    ...(m.id === LOCAL_ID ? { local: true } : { origin: m.origin }),
    ...(m.id !== LOCAL_ID && m.url !== undefined ? { url: m.url } : {}),
    ...(typeof m.theme === 'string' ? { theme: m.theme } : {}),
    ...(typeof m.language === 'string' ? { language: m.language } : {}),
  }));
}

/** `list` with one machine moved right before or after another. */
export function placeMachine(list, id, targetId, after) {
  const moved = list.find((m) => m.id === id);
  if (!moved || id === targetId || !list.some((m) => m.id === targetId)) return list;
  const rest = list.filter((m) => m.id !== id);
  rest.splice(rest.findIndex((m) => m.id === targetId) + (after ? 1 : 0), 0, moved);
  return rest;
}

/** Two letters for the square: `Windows PC` → `WP`, `studio` → `ST`. */
export function initialsOf(name) {
  const words = String(name).trim().split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('');
  return letters.toUpperCase();
}

/** Sessions the user has not looked at since they ended, and open questions (GET /api/overview). */
export function newsCount(items) {
  if (!Array.isArray(items)) return 0;
  return items.filter((i) => i && i.kind !== 'running' && i.kind !== 'task' && (i.unread || i.waitingFor === 'ask' || i.waitingFor === 'secret')).length;
}

/** Sessions with a turn under way (GET /api/overview). */
export function runningCount(items) {
  return Array.isArray(items) ? items.filter((i) => i?.kind === 'running').length : 0;
}

/**
 * What an answer of a machine means. `offline` covers a tunnel that is up in
 * front of a Cockpit that is not (Tailscale Serve answers 502).
 */
export function reachOf(status) {
  if (status === 401) return 'signin';
  if (status === 0 || status >= 500) return 'offline';
  return 'online';
}

/** The same for another web app, which shows its own sign-in and its own errors. */
export function reachOfSite(status) {
  return status === 0 || status === 502 || status === 504 ? 'offline' : 'online';
}
