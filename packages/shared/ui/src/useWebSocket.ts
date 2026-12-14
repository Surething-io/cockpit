import { useEffect, useRef } from 'react';
// Shared backoff schedule — keeps client reconnect curve in sync with the server.
import { wsReconnectDelayMs } from '@cockpit/effect-core';

interface UseWebSocketOptions {
  /** WebSocket URL path, e.g. '/ws/watch?cwd=...' */
  url: string;
  /** Callback for incoming business messages (excludes ping) */
  onMessage: (data: unknown) => void;
  /** Called once the subscription can receive messages, including reconnects. */
  onOpen?: () => void;
  /** Reconnect on foreground to obtain a fresh snapshot from replayable feeds. */
  reconnectOnResume?: boolean;
  /** Whether enabled, defaults to true */
  enabled?: boolean;
}

/* ---------- per-URL connection sharing ---------- */

type Listener = (data: unknown) => void;

interface SharedConnection {
  ws: WebSocket | null;
  listeners: Set<Listener>;
  openListeners: Set<() => void>;
  resumeListeners: Set<Listener>;
  retryCount: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  staleTimer: ReturnType<typeof setTimeout> | null;
  connect: () => void;
  armStaleCheck: () => void;
  disconnect: () => void;
  handleVisibility: () => void;
  destroy: () => void;
}

const connections = new Map<string, SharedConnection>();

/**
 * Longest a resumable feed may go without a single frame before its socket is
 * presumed dead. Both resumable feeds (/ws/session-stream, /ws/global-state)
 * ping every 30s, so two missed pings plus slack means the connection is gone
 * even though the browser still reports it OPEN.
 *
 * This is the backstop for the resume signals below. A phone that sleeps with
 * the page open can wake without firing `visibilitychange` (bfcache restores
 * fire only `pageshow`; some home-screen apps fire neither), and the socket it
 * held is by then a zombie: no frames, no close. Without this the chat waits
 * forever for a "run ended" that was sent to the old connection.
 */
const STALE_SOCKET_MS = 45_000;

/** Window events that, besides `visibilitychange`, can mean "back from a suspend". */
const RESUME_WINDOW_EVENTS = ['pageshow', 'online'] as const;

/**
 * Wake detection: the fast path for a resume that fires no event at all.
 *
 * A sleeping phone freezes the page's JS, timers included. A short repeating
 * timer therefore notices a wake on its first tick afterwards: the gap since
 * the previous tick is far longer than the tick itself. That turns "back from
 * sleep" into a reconnect within ~WAKE_TICK_MS instead of waiting out the
 * STALE_SOCKET_MS backstop. One ticker for the whole page, running only while
 * some feed has opted into resume.
 */
const WAKE_TICK_MS = 3_000;
const WAKE_GAP_MS = WAKE_TICK_MS + 7_000;
const resumeConnections = new Set<SharedConnection>();
let wakeTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleWakeTick(last: number): void {
  wakeTimer = setTimeout(() => {
    const now = Date.now();
    if (now - last > WAKE_GAP_MS) resumeConnections.forEach((conn) => conn.handleVisibility());
    scheduleWakeTick(now);
  }, WAKE_TICK_MS);
}

function watchForWake(conn: SharedConnection): void {
  resumeConnections.add(conn);
  if (wakeTimer === null) scheduleWakeTick(Date.now());
}

function unwatchForWake(conn: SharedConnection): void {
  resumeConnections.delete(conn);
  if (resumeConnections.size === 0 && wakeTimer !== null) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
}

/* ---------- reconnect notification ---------- */

type ReconnectListener = () => void;
const reconnectListeners = new Set<ReconnectListener>();

/**
 * Subscribe to "a shared socket reopened after having dropped".
 *
 * The signal a caller usually wants is "the server went away and came back",
 * which most often means it was restarted — e.g. by an upgrade. Fires only for
 * genuine reconnects, never for the first connect of a URL.
 *
 * Module-level rather than per-hook so a subscriber sees the event regardless
 * of which URL's socket bounced, and only once per bounce.
 */
export function onWsReconnect(fn: ReconnectListener): () => void {
  reconnectListeners.add(fn);
  return () => {
    reconnectListeners.delete(fn);
  };
}

function getOrCreateConnection(url: string): SharedConnection {
  const existing = connections.get(url);
  if (existing) return existing;

  const conn: SharedConnection = {
    ws: null,
    listeners: new Set(),
    openListeners: new Set(),
    resumeListeners: new Set(),
    retryCount: 0,
    retryTimer: null,
    staleTimer: null,

    connect() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}${url}`;
      const ws = new WebSocket(wsUrl);
      conn.ws = ws;

      ws.onopen = () => {
        if (conn.ws !== ws) return;
        // A non-zero retryCount means this open follows at least one close, so
        // it is a reconnect rather than the initial connect for this URL.
        const isReconnect = conn.retryCount > 0;
        conn.retryCount = 0;
        conn.armStaleCheck();
        conn.openListeners.forEach((fn) => {
          try {
            fn();
          } catch (err) {
            console.error('[useWebSocket] open listener threw', err);
          }
        });
        if (isReconnect) {
          reconnectListeners.forEach((fn) => {
            try {
              fn();
            } catch (err) {
              // Same isolation rule as the message listeners below: one bad
              // subscriber must not starve the others.
              console.error('[useWebSocket] reconnect listener threw', err);
            }
          });
        }
      };

      ws.onmessage = (e) => {
        if (conn.ws !== ws) return;
        // Every frame, ping included, proves the connection is alive.
        conn.armStaleCheck();
        let msg: unknown;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return; // Ignore parse errors
        }
        if ((msg as { type?: string })?.type === 'ping') return;
        // Isolate each listener. `Array.prototype.forEach` ABORTS on the first
        // callback that throws, so without this a single listener choking on an
        // unexpected message shape silently starves every listener registered
        // after it — and the old outer try/catch swallowed the error, leaving no
        // trace at all. That is exactly what happened when the `graphProgress`
        // message type was added: its `data` is an object, several existing
        // handlers did `data.some(...)` unguarded, and the Code Map's progress
        // listener (registered later) never ran.
        conn.listeners.forEach(listener => {
          try {
            listener(msg);
          } catch (err) {
            console.error('[useWebSocket] listener threw; other listeners unaffected', err);
          }
        });
      };

      ws.onclose = () => {
        if (conn.ws !== ws || conn.listeners.size === 0) return;
        conn.ws = null;
        if (conn.staleTimer !== null) clearTimeout(conn.staleTimer);
        conn.staleTimer = null;
        const delay = wsReconnectDelayMs(conn.retryCount);
        conn.retryCount++;
        conn.retryTimer = setTimeout(() => {
          conn.retryTimer = null;
          conn.connect();
        }, delay);
      };

      ws.onerror = () => {
        // onclose will fire immediately after
      };
    },

    armStaleCheck() {
      if (conn.staleTimer !== null) clearTimeout(conn.staleTimer);
      conn.staleTimer = null;
      if (conn.resumeListeners.size === 0) return;
      conn.staleTimer = setTimeout(() => {
        conn.staleTimer = null;
        // Hidden: a frozen page legitimately misses pings — check again later
        // rather than reconnect in the background. The timer usually fires late
        // anyway, right after the page thaws, which is exactly when it matters.
        // (The wake ticker usually gets there first; this covers a socket that
        // died while the page stayed awake, e.g. a network switch.)
        if (document.visibilityState !== 'visible') conn.armStaleCheck();
        else conn.handleVisibility();
      }, STALE_SOCKET_MS);
    },

    disconnect() {
      if (conn.retryTimer !== null) clearTimeout(conn.retryTimer);
      conn.retryTimer = null;
      if (conn.staleTimer !== null) clearTimeout(conn.staleTimer);
      conn.staleTimer = null;
      const ws = conn.ws;
      conn.ws = null;
      ws?.close();
    },

    handleVisibility() {
      if (document.visibilityState !== 'visible') return;
      // A suspended page can resume with a stale socket that still reports OPEN.
      conn.disconnect();
      conn.connect();
    },

    destroy() {
      conn.disconnect();
      connections.delete(url);
    },
  };

  connections.set(url, conn);
  conn.connect();
  return conn;
}

/* ---------- hook ---------- */

/**
 * WebSocket hook wrapping connection, auto-reconnect (exponential backoff), and heartbeat handling.
 * Multiple calls with the same URL share a single WebSocket connection.
 */
export function useWebSocket({ url, onMessage, onOpen, reconnectOnResume = false, enabled = true }: UseWebSocketOptions): void {
  const onMessageRef = useRef(onMessage);
  const onOpenRef = useRef(onOpen);
  useEffect(() => { onMessageRef.current = onMessage; });
  useEffect(() => { onOpenRef.current = onOpen; });

  useEffect(() => {
    if (!enabled) return;

    const listener: Listener = (data) => onMessageRef.current(data);
    const openListener = () => onOpenRef.current?.();
    const conn = getOrCreateConnection(url);
    conn.listeners.add(listener);
    conn.openListeners.add(openListener);
    if (reconnectOnResume) {
      conn.resumeListeners.add(listener);
      if (conn.resumeListeners.size === 1) {
        document.addEventListener('visibilitychange', conn.handleVisibility);
        for (const name of RESUME_WINDOW_EVENTS) window.addEventListener(name, conn.handleVisibility);
        watchForWake(conn);
        if (conn.ws?.readyState === WebSocket.OPEN) conn.armStaleCheck();
      }
    }
    if (conn.ws?.readyState === WebSocket.OPEN) openListener();

    return () => {
      conn.listeners.delete(listener);
      conn.openListeners.delete(openListener);
      if (conn.resumeListeners.delete(listener) && conn.resumeListeners.size === 0) {
        document.removeEventListener('visibilitychange', conn.handleVisibility);
        for (const name of RESUME_WINDOW_EVENTS) window.removeEventListener(name, conn.handleVisibility);
        unwatchForWake(conn);
        if (conn.staleTimer !== null) clearTimeout(conn.staleTimer);
        conn.staleTimer = null;
      }
      if (conn.listeners.size === 0) {
        conn.destroy();
      }
    };
  }, [url, enabled, reconnectOnResume]);
}
