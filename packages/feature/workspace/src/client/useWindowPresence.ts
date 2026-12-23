import { useEffect, useRef } from 'react';
import { Effect, Fiber, Schedule } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { GLOBAL_STATE_FEED_URL } from '@cockpit/feature-agent';
import { onWsReconnect, useWebSocket } from '@cockpit/shared-ui';
import { browserUuid } from '@cockpit/shared-utils/browserUuid';
import { isWindowCall, type WindowPlace } from '../windowPresence';
import { ackWindowCall, reportWindow, reportWindowClosed } from './effect/windowClient';

/**
 * Tells the server where this window is, so `cockpit focus` can answer "what is
 * the user looking at", and — with `onShow` — lets `cockpit … show` bring it
 * somewhere. Top-level pages only: a project frame's workspace reports for it.
 *
 * Focus is polled: when the focus sits in a project iframe the parent gets no
 * focus event, while `document.hasFocus()` covers its frames. One comparison a
 * second; a request goes out only when something changed.
 */
export function useWindowPresence(
  place: () => WindowPlace | null,
  onShow?: (target: { cwd: string; sessionId?: string }) => void,
): void {
  const latest = useRef({ place, onShow });
  useEffect(() => { latest.current = { place, onShow }; });
  const windowId = useRef<string | null>(null);

  useEffect(() => {
    if (window.self !== window.top) return;
    const id = browserUuid();
    windowId.current = id;
    let reported = '';
    const tick = Effect.suspend(() => {
      const at = latest.current.place();
      if (!at) return Effect.void;
      const report = { ...at, windowId: id, focused: document.hasFocus(), canShow: !!latest.current.onShow };
      const key = JSON.stringify(report);
      if (key === reported) return Effect.void;
      reported = key;
      return reportWindow(report).pipe(Effect.catchAll(() => Effect.sync(() => { reported = ''; })));
    });
    const fiber = BrowserRuntime.runFork(tick.pipe(Effect.repeat(Schedule.spaced('1 second'))));
    // The server forgets windows when it restarts.
    const offReconnect = onWsReconnect(() => { reported = ''; });
    const closed = () => { BrowserRuntime.runFork(reportWindowClosed(id).pipe(Effect.ignore)); };
    // A page restored from the back/forward cache reports again.
    const restored = () => { reported = ''; };
    window.addEventListener('pagehide', closed);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('pagehide', closed);
      window.removeEventListener('pageshow', restored);
      offReconnect();
      BrowserRuntime.runFork(Fiber.interrupt(fiber));
      windowId.current = null;
      closed();
    };
  }, []);

  useWebSocket({
    url: GLOBAL_STATE_FEED_URL,
    onMessage: (message) => {
      if (!windowId.current || !isWindowCall(message, windowId.current)) return;
      if (message.show) latest.current.onShow?.(message.show);
      BrowserRuntime.runFork(ackWindowCall(message.callId).pipe(Effect.ignore));
    },
  });
}
