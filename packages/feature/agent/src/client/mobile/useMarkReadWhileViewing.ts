'use client';

import { useEffect, useState } from 'react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { markSessionRead, matchesReadSession } from '../effect/sessionReadClient';
import type { GlobalSession } from '../GlobalSessionMonitor';

interface MarkReadOptions {
  cwd: string;
  sessionId?: string;
  engine?: string;
  /** The chat page is the one on-screen (not slid away behind the list). */
  isActive: boolean;
  /** A run is streaming — its result is not finished, so there is nothing to "read" yet. */
  isRunning: boolean;
  globalSessions: readonly GlobalSession[];
}

/**
 * /m's counterpart of the desktop tab system's read runner (useTabState): while
 * the phone is showing a session whose run finished unseen, clear the unread
 * mark in both stores (global state + scheduled tasks).
 *
 * Fires only when the feed says the row IS unread, so an ordinary open costs no
 * request. Keyed on the row's `lastActive` as well: a run that finishes again
 * while the chat stays open re-marks it, and a write the server declined (the
 * read boundary predates newer output) is retried once the newer frame lands.
 * Leaving — page hidden, chat slid away, session switched — cancels an in-flight
 * read before its write, the same `stillVisible` guard the desktop uses.
 */
export function useMarkReadWhileViewing({ cwd, sessionId, engine, isActive, isRunning, globalSessions }: MarkReadOptions) {
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible',
  );
  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  const row = sessionId
    ? globalSessions.find((s) => s.cwd === cwd && matchesReadSession(s, { sessionId, engine }))
    : undefined;
  const unreadAt = row?.status === 'unread' ? row.lastActive : null;
  const viewing = isActive && pageVisible && !isRunning;

  useEffect(() => {
    if (!viewing || !sessionId || unreadAt === null) return;
    let left = false;
    const stillVisible = () => !left && document.visibilityState === 'visible';
    void BrowserRuntime.runPromise(markSessionRead(cwd, sessionId, engine, stillVisible));
    return () => { left = true; };
  }, [viewing, cwd, sessionId, engine, unreadAt]);
}
