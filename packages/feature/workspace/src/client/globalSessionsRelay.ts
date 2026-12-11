'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocalChoice, useWebSocket, writeLocalChoice } from '@cockpit/shared-ui';
import { MOBILE_GLOBAL_STATE_FEED_URL, loadRecentSessions, sortSessionsForDisplay, type GlobalSession, type RecentSessionInfo } from '@cockpit/feature-agent';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { handleProjectSidebarMessage } from './projectSidebarMessages';

/**
 * Data for the session column's cross-project scopes, fetched ONCE in the
 * workspace window and relayed to the project iframes, instead of once per
 * iframe.
 *
 * - "global": the full live feed (everything state.json retains, up to 100
 *   rows), re-pushed whole on every state.json change. One socket per iframe
 *   made the server build and send that snapshot N times.
 * - "pr": the same feed for liveness, plus the PRs sessions opened. Those only
 *   come from GET /api/global-state, which reads every retained transcript —
 *   so it is fetched when the scope turns on and again only when a run ends
 *   (a PR can only appear while a session runs), never per snapshot.
 *
 *   workspace → iframe   GLOBAL_SESSIONS { sessions, numbers, pullRequestSessions }
 *                        on every snapshot / renumber / PR fetch
 *   iframe → workspace   Topics.GlobalSessionsRequest   on mount, for the last one
 *
 * Both sides read the same browser-local choice, so the workspace subscribes
 * only while a cross-project scope is shown (set from any iframe; `storage`
 * carries it up).
 */

export type SessionListScope = 'project' | 'global' | 'pr' | 'tasks';
export const SESSION_LIST_SCOPES: readonly SessionListScope[] = ['project', 'global', 'pr', 'tasks'];
/** Browser-local: what the session column lists — this project's tabs, every
 *  project's sessions, their PRs, or the scheduled tasks. */
export const TAB_LIST_SCOPE = 'cockpit:tab-list-scope';

export function useSessionListScope(): [SessionListScope, (scope: SessionListScope) => void] {
  return useLocalChoice(TAB_LIST_SCOPE, SESSION_LIST_SCOPES, 'project');
}

/** Back to this project's tabs — picking a project in the sidebar means "work in
 *  this project", so its own tabs are what the column should show. */
export function resetSessionListScope(): void {
  writeLocalChoice(TAB_LIST_SCOPE, 'project');
}

/** Show every project's sessions — the sidebar's running / unread badges jump here. */
export function showGlobalSessionList(): void {
  writeLocalChoice(TAB_LIST_SCOPE, 'global');
}

/** Show the scheduled tasks — the sidebar's task count badge jumps here. */
export function showScheduledTaskList(): void {
  writeLocalChoice(TAB_LIST_SCOPE, 'tasks');
}

const SNAPSHOT = 'GLOBAL_SESSIONS';

const noop = () => {};

/** Payload relayed to each project iframe. */
export interface GlobalSessionsSnapshot {
  sessions: GlobalSession[];
  /** "project.session" for every open tab, keyed `${cwd}\n${sessionId}` —
   *  the workspace's liveSessionNumbers, so rows show the board's coordinates. */
  numbers: Record<string, string>;
  /** Sessions that opened PRs (only their ids, titles and `pullRequests`);
   *  empty unless the PR scope is on. */
  pullRequestSessions: RecentSessionInfo[];
}

const EMPTY: GlobalSessionsSnapshot = { sessions: [], numbers: {}, pullRequestSessions: [] };

/** Drop the fetch's heavy search fields: the column needs ids, title and PRs only. */
const slimPullRequestSessions = (sessions: readonly RecentSessionInfo[]): RecentSessionInfo[] =>
  sessions
    .filter((s) => (s.pullRequests?.length ?? 0) > 0)
    .map(({ searchText: _s, firstMessages: _f, lastMessages: _l, ...rest }) => rest);

/** Workspace side: subscribe while a cross-project scope is on, relay to every project iframe. */
export function useGlobalSessionsRelay(
  iframeRefs: RefObject<Map<string, HTMLIFrameElement>>,
  sessionNumbers: Record<string, string>,
): void {
  const [scope] = useSessionListScope();
  // Any cross-project scope gets relayed tab numbers; only the two session
  // lists need the full feed (the task list fetches its own small list).
  const relayOn = scope !== 'project';
  const enabled = scope === 'global' || scope === 'pr';
  const wantsPullRequests = scope === 'pr';
  const relayOnRef = useRef(relayOn);
  const sessionsRef = useRef<GlobalSession[] | null>(null);
  const numbersRef = useRef(sessionNumbers);
  const pullRequestsRef = useRef<RecentSessionInfo[]>([]);
  const wantsPullRequestsRef = useRef(wantsPullRequests);
  const fetchSeqRef = useRef(0);

  const snapshot = useCallback((): GlobalSessionsSnapshot | null => {
    if (!relayOnRef.current) return null;
    return { sessions: sessionsRef.current ?? [], numbers: numbersRef.current, pullRequestSessions: pullRequestsRef.current };
  }, []);

  const broadcast = useCallback(() => {
    const current = snapshot();
    if (!current) return;
    for (const iframe of iframeRefs.current.values()) {
      iframe.contentWindow?.postMessage({ type: SNAPSHOT, ...current }, '*');
    }
  }, [iframeRefs, snapshot]);

  const fetchPullRequests = useCallback(() => {
    const seq = ++fetchSeqRef.current;
    void BrowserRuntime.runPromiseExit(loadRecentSessions()).then((exit) => {
      // A newer fetch, or the scope left PR meanwhile: this answer is stale.
      if (seq !== fetchSeqRef.current || !wantsPullRequestsRef.current || exit._tag !== 'Success') return;
      pullRequestsRef.current = slimPullRequestSessions(exit.value);
      broadcast();
    });
  }, [broadcast]);

  const onSessions = useCallback((sessions: GlobalSession[]) => {
    const previous = sessionsRef.current;
    sessionsRef.current = sessions;
    broadcast();
    if (!wantsPullRequestsRef.current || !previous) return;
    // A run ended (was loading, is not any more): it may have opened a PR.
    const loadingBefore = new Set(previous.filter((s) => s.status === 'loading').map((s) => `${s.cwd}\n${s.sessionId}`));
    const ended = sessions.some((s) => s.status !== 'loading' && loadingBefore.has(`${s.cwd}\n${s.sessionId}`));
    if (ended) fetchPullRequests();
  }, [broadcast, fetchPullRequests]);

  const onMessage = useCallback((msg: unknown) => handleProjectSidebarMessage(msg, onSessions, noop), [onSessions]);
  useWebSocket({ url: MOBILE_GLOBAL_STATE_FEED_URL, onMessage, enabled });

  // A tab opened, closed or dragged renumbers rows without a new snapshot.
  useEffect(() => {
    numbersRef.current = sessionNumbers;
    broadcast();
  }, [sessionNumbers, broadcast]);

  useEffect(() => {
    wantsPullRequestsRef.current = wantsPullRequests;
    if (wantsPullRequests) {
      fetchPullRequests();
    } else {
      fetchSeqRef.current += 1;
      pullRequestsRef.current = [];
    }
  }, [wantsPullRequests, fetchPullRequests]);

  // Off: drop the cached snapshot so a later switch-on never shows a stale list.
  useEffect(() => { if (!enabled) sessionsRef.current = null; }, [enabled]);

  // Task list: a change made in one project iframe (e.g. opening a task's
  // session marks it read) reaches only this window. Pass it on to every
  // project iframe, whose useScheduledTasks reloads on it. Changes made in this
  // window already reach the iframes (useScheduledTasks' notifyChanged).
  const relayTasks = scope === 'tasks';
  useEffect(() => {
    if (!relayTasks) return;
    const onChanged = (event: MessageEvent) => {
      if (event.data?.type !== Topics.ScheduledTasksChanged.legacyType) return;
      const frames = [...iframeRefs.current.values()];
      if (!frames.some((iframe) => iframe.contentWindow === event.source)) return;
      for (const iframe of frames) {
        iframe.contentWindow?.postMessage({ type: Topics.ScheduledTasksChanged.legacyType }, '*');
      }
    };
    window.addEventListener('message', onChanged);
    return () => window.removeEventListener('message', onChanged);
  }, [relayTasks, iframeRefs]);

  // Turned on (e.g. straight into the task list): push the numbers right away.
  useEffect(() => {
    relayOnRef.current = relayOn;
    if (relayOn) broadcast();
  }, [relayOn, broadcast]);

  useEffect(() => {
    const onRequest = (event: MessageEvent) => {
      if (event.data?.type !== Topics.GlobalSessionsRequest.legacyType) return;
      const current = snapshot();
      const source = event.source as Window | null;
      if (!current || !source) return;
      const fromProject = [...iframeRefs.current.values()].some((iframe) => iframe.contentWindow === source);
      if (fromProject) source.postMessage({ type: SNAPSHOT, ...current }, '*');
    };
    window.addEventListener('message', onRequest);
    return () => window.removeEventListener('message', onRequest);
  }, [iframeRefs, snapshot]);
}

/**
 * Project iframe side: the relayed snapshot, sessions in display order. Mounted
 * only while a cross-project scope is shown. Outside the workspace (no parent
 * window) it subscribes directly, so the column still works when a project
 * page is opened on its own (no tab coordinates, no PRs there).
 */
export function useGlobalSessions(): GlobalSessionsSnapshot {
  const [snapshot, setSnapshot] = useState<GlobalSessionsSnapshot>(EMPTY);
  const [standalone] = useState(() => typeof window !== 'undefined' && window.parent === window);

  useEffect(() => {
    if (standalone) return;
    const onSnapshot = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== SNAPSHOT) return;
      if (!Array.isArray(event.data.sessions)) return;
      setSnapshot({
        sessions: event.data.sessions,
        numbers: event.data.numbers ?? {},
        pullRequestSessions: Array.isArray(event.data.pullRequestSessions) ? event.data.pullRequestSessions : [],
      });
    };
    window.addEventListener('message', onSnapshot);
    publishTopic(Topics.GlobalSessionsRequest, {});
    return () => window.removeEventListener('message', onSnapshot);
  }, [standalone]);

  const onMessage = useCallback(
    (msg: unknown) => handleProjectSidebarMessage(msg, (sessions) => setSnapshot({ ...EMPTY, sessions }), noop),
    [],
  );
  useWebSocket({ url: MOBILE_GLOBAL_STATE_FEED_URL, onMessage, enabled: standalone });

  // Same order as the board and /m: running, then unread, then newest first.
  return useMemo(() => ({ ...snapshot, sessions: sortSessionsForDisplay(snapshot.sessions) }), [snapshot]);
}
