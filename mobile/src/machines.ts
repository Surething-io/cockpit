/**
 * The computers of the list: storage, signing in, and asking one how it is. What a link, an
 * answer and a name mean is the desktop app's (desktop/src/machines.mjs).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { newsCount, parseOpenLink, reachOf, reachOfSite, readHealth, runningCount, siteOfLink } from '../../desktop/src/machines.mjs';
import type { StringKey } from './strings';

export { initialsOf } from '../../desktop/src/machines.mjs';

export type Theme = 'light' | 'dark';
export interface Machine {
  id: string;
  name: string;
  origin: string;
  /** The address of some other web app than Cockpit. Only its page is loaded. */
  url?: string;
  /** The computer itself, whatever address leads to it. */
  serverId: string | null;
  /** What its page looked like last, for the bar above it. */
  theme?: Theme;
}
/** signin: it answers, but does not accept the token. */
export type Reach = 'online' | 'offline' | 'signin';
export interface Status { reach: Reach; news: number; running: number }

const LIST_KEY = 'machines';
const ACTIVE_KEY = 'active';
const TIMEOUT_MS = 8_000;
// The token is a password for the whole computer: it goes to the Keychain / Keystore.
const tokenKey = (id: string) => `token.${id}`;

export const hostOf = (machine: Machine) => new URL(machine.origin).host;
/** Nothing behind the address of another web app; its other errors are its own pages. */
export const isDown = (status: number) => reachOfSite(status) === 'offline';
export const isOn = (origin: string, url: string) => url === origin || url.startsWith(`${origin}/`);

export async function loadMachines(): Promise<{ machines: Machine[]; activeId: string | null; tokens: Map<string, string> }> {
  const [list, activeId] = await Promise.all([AsyncStorage.getItem(LIST_KEY), AsyncStorage.getItem(ACTIVE_KEY)]);
  let saved: unknown = [];
  try { saved = JSON.parse(list ?? '[]'); } catch { /* an unreadable list is an empty one */ }
  const machines = (Array.isArray(saved) ? saved as Machine[] : []).filter((m) => typeof m?.id === 'string' && parseOpenLink(m.origin)?.origin === m.origin && (m.url === undefined || parseOpenLink(m.url)?.origin === m.origin));
  const tokens = new Map<string, string>();
  await Promise.all(machines.map(async ({ id }) => {
    const token = await SecureStore.getItemAsync(tokenKey(id)).catch(() => null);
    if (token) tokens.set(id, token);
  }));
  return { machines, activeId, tokens };
}

export const saveMachines = (machines: Machine[]) => AsyncStorage.setItem(LIST_KEY, JSON.stringify(machines));
export const saveActive = (id: string) => AsyncStorage.setItem(ACTIVE_KEY, id);
export const saveToken = (id: string, token: string | null) =>
  (token ? SecureStore.setItemAsync(tokenKey(id), token) : SecureStore.deleteItemAsync(tokenKey(id)));

/** Status 0 when nothing answered. */
async function get(url: string, token: string | null = null): Promise<{ status: number; text: string }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: 'omit', cache: 'no-store', signal: abort.signal });
    return { status: res.status, text: await res.text().catch(() => '') };
  } catch {
    return { status: 0, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

export interface Link { origin: string; token: string | null; name: string }
export const readLink = (text: string): Link | null => parseOpenLink(text);
/** The same text as the address of some other web app. */
export const siteOf = (text: string) => siteOfLink(text);

/** Who answers there: a Cockpit that lets us in, or some other web app (`url`)? */
export async function tryLink(text: string, { origin, token }: Link): Promise<{ error: StringKey } | { serverId: string | null; url?: string }> {
  const { status, text: body } = await get(`${origin}/api/health`, token);
  const answer = readHealth(status, body) as { error: StringKey } | { health: { serverId?: unknown } } | null;
  if (answer && 'error' in answer) return answer;
  if (answer) return { serverId: typeof answer.health.serverId === 'string' ? answer.health.serverId : null };
  const { url } = siteOf(text);
  if (status === 0 || reachOfSite((await get(url)).status) === 'offline') return { error: 'linkUnreachable' };
  return { serverId: null, url };
}

/** Is it there, and does it have something for the user? One small request. */
export async function askStatus(machine: Machine, token: string | null): Promise<Status> {
  if (machine.url) return { reach: reachOfSite((await get(machine.url)).status) as Reach, news: 0, running: 0 };
  const { status, text } = await get(`${machine.origin}/api/overview`, token);
  let items: unknown = null; // an older Cockpit has no overview
  try { if (status === 200) items = (JSON.parse(text) as { items?: unknown } | null)?.items; } catch { /* not JSON: none */ }
  return { reach: reachOf(status) as Reach, news: newsCount(items), running: runningCount(items) };
}
