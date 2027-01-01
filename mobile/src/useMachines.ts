import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { clearCookies } from '../modules/session-cookies';
import { askStatus, loadMachines, readLink, saveActive, saveMachines, saveToken, siteOf, tryLink, type Machine, type Status } from './machines';
import type { StringKey } from './strings';

const POLL_MS = 20_000;
/** While the computer in front is away. */
const POLL_AWAY_MS = 5_000;
// Until it has been asked: its page is being opened meanwhile and says so if it cannot be.
const UNKNOWN: Status = { reach: 'online', news: 0, running: 0 };
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** The list of computers, which one is in front, and how each is doing. */
export function useMachines() {
  const [ready, setReady] = useState(false);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<string, Status>>({});
  /** Counts the links a computer was given: a new one needs a new page. */
  const [links, setLinks] = useState<Record<string, number>>({});
  const list = useRef<Machine[]>([]);
  const tokens = useRef(new Map<string, string>());
  const misses = useRef(new Map<string, number>());

  const update = useCallback((next: Machine[]) => {
    list.current = next;
    setMachines(next);
    void saveMachines(next).catch(() => {});
  }, []);
  const change = useCallback((id: string, next: Partial<Machine>) => update(list.current.map((m) => (m.id === id ? { ...m, ...next } : m))), [update]);
  const report = useCallback((id: string, next: Status) => setStatus((all) => {
    const now = all[id];
    return now && now.reach === next.reach && now.news === next.news && now.running === next.running ? all : { ...all, [id]: next };
  }), []);
  const select = useCallback((id: string) => {
    setActiveId(id);
    void saveActive(id).catch(() => {});
  }, []);

  /** Its token is no good. Forgotten at once: showing a wrong one again and again gets the phone blocked. */
  const deny = useCallback((id: string) => {
    tokens.current.delete(id);
    void saveToken(id, null).catch(() => {});
    report(id, { reach: 'signin', news: 0, running: 0 });
  }, [report]);

  const check = useCallback(async (id: string) => {
    const machine = list.current.find((m) => m.id === id);
    if (!machine) return;
    const token = tokens.current.get(id) ?? null;
    const answer = await askStatus(machine, token);
    // Removed, or given another link, while this was under way.
    const now = list.current.find((m) => m.id === id);
    if (now?.origin !== machine.origin || now.url !== machine.url || (tokens.current.get(id) ?? null) !== token) return;
    if (answer.reach === 'signin') return deny(id);
    const missed = answer.reach === 'offline' ? (misses.current.get(id) ?? 0) + 1 : 0;
    misses.current.set(id, missed);
    // One missed answer is not news: what was known stays until the second.
    if (missed !== 1) report(id, answer);
  }, [deny, report]);

  /** The page did not load: that is the first miss. */
  const fail = useCallback((id: string) => {
    misses.current.set(id, 1);
    report(id, { reach: 'offline', news: 0, running: 0 });
  }, [report]);

  useEffect(() => {
    void loadMachines().catch(() => ({ machines: [], activeId: null, tokens: new Map<string, string>() })).then((saved) => {
      list.current = saved.machines;
      tokens.current = saved.tokens;
      setMachines(saved.machines);
      setActiveId(saved.machines.find((m) => m.id === saved.activeId)?.id ?? saved.machines[0]?.id ?? null);
      setReady(true);
    });
  }, []);

  const [inFront, setInFront] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => setInFront(state === 'active'));
    return () => listener.remove();
  }, []);
  const checkAll = useCallback(() => list.current.forEach((m) => void check(m.id)), [check]);
  useEffect(() => {
    if (!ready || !inFront) return;
    checkAll();
    // Another web app has no news, so it is asked only when it did not answer.
    const timer = setInterval(() => list.current.forEach((m) => { if (!m.url || misses.current.get(m.id)) void check(m.id); }), POLL_MS);
    return () => clearInterval(timer);
  }, [ready, inFront, check, checkAll]);
  const waiting = activeId !== null && status[activeId]?.reach === 'offline';
  useEffect(() => {
    if (!waiting || !inFront) return;
    const timer = setInterval(() => void check(activeId), POLL_AWAY_MS);
    return () => clearInterval(timer);
  }, [waiting, inFront, activeId, check]);

  /** Add a computer by its open link, or any web app by its address, or give `existing` a new one. Puts it in front. */
  const connect = useCallback(async (text: string, name: string, existing?: string): Promise<StringKey | null> => {
    const link = readLink(text);
    if (!link) return 'linkInvalid';
    const answer = await tryLink(text, link);
    const site = siteOf(text);
    const same = (m: Machine) => (m.url ? m.url === site.url : m.origin === link.origin) || ('serverId' in answer && answer.serverId !== null && m.serverId === answer.serverId);
    const known = list.current.find((m) => m.id !== existing && same(m));
    // One that waits for a new link has just got it, whichever way it was entered.
    const target = existing ?? (known && status[known.id]?.reach === 'signin' ? known.id : undefined);
    if (known && known.id !== target) return 'linkTaken';
    if ('error' in answer) return answer.error;
    if (existing && !list.current.some((m) => m.id === existing)) return null; // removed meanwhile

    const id = target ?? newId();
    const token = answer.url ? null : link.token; // of another web app it is part of the address
    if (token) tokens.current.set(id, token); else tokens.current.delete(id);
    await saveToken(id, token).catch(() => {});
    misses.current.delete(id);
    if (target) change(id, { origin: link.origin, url: answer.url, serverId: answer.serverId, theme: undefined });
    else update([...list.current, { id, name: name.trim() || (answer.url ? site : link).name, origin: link.origin, url: answer.url, serverId: answer.serverId }]);
    setLinks((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 }));
    report(id, UNKNOWN);
    select(id);
    void check(id);
    return null;
  }, [change, check, report, select, status, update]);

  const remove = useCallback((id: string) => {
    const gone = list.current.find((m) => m.id === id);
    if (!gone) return;
    const rest = list.current.filter((m) => m.id !== id);
    tokens.current.delete(id);
    misses.current.delete(id);
    update(rest);
    if (activeId === id) {
      if (rest[0]) select(rest[0].id);
      else setActiveId(null);
    }
    void saveToken(id, null).catch(() => {});
    void clearCookies(gone.origin).catch(() => {});
  }, [activeId, select, update]);

  const move = useCallback((id: string, by: 1 | -1) => {
    const next = [...list.current];
    const from = next.findIndex((m) => m.id === id);
    if (from < 0 || !next[from + by]) return;
    next.splice(from + by, 0, ...next.splice(from, 1));
    update(next);
  }, [update]);

  return {
    ready, machines, activeId, select, connect, remove, move, change, check, checkAll, fail, deny,
    statusOf: (id: string) => status[id] ?? UNKNOWN,
    tokenOf: (id: string) => tokens.current.get(id) ?? null,
    linkOf: (id: string) => links[id] ?? 0,
  };
}
