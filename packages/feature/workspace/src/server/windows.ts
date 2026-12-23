/**
 * The open Cockpit windows and which one the user used last — for `cockpit focus`
 * and `cockpit session <id> show` (PDR-0004). In memory only: windows report
 * again after a restart.
 *
 * A report can outlive its window (a crash, a sleeping laptop), so nothing here
 * is trusted without asking: `call` addresses one window over the global-state
 * feed and waits for its ack. Pinned to globalThis: reports, acks and calls
 * arrive through separately bundled route modules.
 */
import { randomUUID } from 'node:crypto';
import { Deferred, Effect, Option } from 'effect';
import type { WindowCall, WindowReport } from '../windowPresence';
import { broadcastToGlobalState } from '@cockpit/shared-utils/globalStateBroadcast';

export type { WindowCall, WindowReport };

export interface OpenWindow extends WindowReport {
  /** When the user last came to it or moved in it. 0: not since it opened. */
  usedAt: number;
  /** When the user left it; absent while it is focused or never was. */
  leftAt?: number;
}

const ACK_TIMEOUT = '1 second';
const MAX_WINDOWS = 50;

const g = globalThis as unknown as {
  __cockpitWindows?: { open: Map<string, OpenWindow>; calls: Map<string, Deferred.Deferred<void>> };
};
const state = g.__cockpitWindows ?? (g.__cockpitWindows = { open: new Map(), calls: new Map() });

export function reportWindow(report: WindowReport): void {
  const before = state.open.get(report.windowId);
  const now = Date.now();
  state.open.set(report.windowId, {
    ...report,
    // Leaving does not count as use: its report can arrive after the next window's.
    usedAt: report.focused ? now : before?.usedAt ?? 0,
    ...(report.focused ? {} : { leftAt: before?.focused ? now : before?.leftAt }),
  });
  if (state.open.size > MAX_WINDOWS) state.open.delete(byUse().at(-1)!.windowId);
}

export function forgetWindow(windowId: string): void {
  state.open.delete(windowId);
}

const byUse = (): OpenWindow[] => [...state.open.values()].sort((a, b) => b.usedAt - a.usedAt);

/** The window received the call. False: nothing was waiting for it any more. */
export const ackCall = (callId: string): Effect.Effect<boolean> => Effect.suspend(() => {
  const waiting = state.calls.get(callId);
  return waiting ? Deferred.succeed(waiting, undefined) : Effect.succeed(false);
});

/** Address one window and wait for its ack; one that does not answer is forgotten. */
const call = (windowId: string, show?: WindowCall['show']): Effect.Effect<boolean> => Effect.gen(function* () {
  const callId = randomUUID();
  const ack = yield* Deferred.make<void>();
  state.calls.set(callId, ack);
  const message: WindowCall = { type: 'window-call', windowId, callId, ...(show ? { show } : {}) };
  yield* Effect.sync(() => broadcastToGlobalState({ ...message }));
  const answered = yield* Deferred.await(ack).pipe(
    Effect.timeoutOption(ACK_TIMEOUT),
    Effect.ensuring(Effect.sync(() => state.calls.delete(callId))),
  );
  if (Option.isSome(answered)) return true;
  forgetWindow(windowId);
  return false;
});

/** The most recently used of `windows` that answers, sent to `show` when given. */
const firstAlive = (windows: OpenWindow[], show?: WindowCall['show']): Effect.Effect<OpenWindow | null> =>
  Effect.gen(function* () {
    for (const w of windows) if (yield* call(w.windowId, show)) return w;
    return null;
  });

/** Where the user is, or was last; null when no window has been used. */
export const focusedWindow: Effect.Effect<OpenWindow | null> =
  Effect.suspend(() => firstAlive(byUse().filter((w) => w.usedAt > 0)));

/** Bring the last used window to a place; null when none can go there. */
export const showInWindow = (target: NonNullable<WindowCall['show']>): Effect.Effect<OpenWindow | null> =>
  Effect.suspend(() => firstAlive(byUse().filter((w) => w.canShow), target));
