/** Window presence calls (see ../../windowPresence.ts). Best effort: a lost report only makes `cockpit focus` older. */
import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import type { WindowReport } from '../../windowPresence';

/** `keepalive` lets the closing report outlive the page. */
const post = (path: string, body: unknown): Effect.Effect<void, AppError> => Effect.tryPromise({
  try: async () => {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  },
  catch: (cause) => new AppError({ message: `${path} failed`, cause }),
});

export const reportWindow = (report: WindowReport) => post('/api/windows/report', report);
export const reportWindowClosed = (windowId: string) => post('/api/windows/report', { windowId, closed: true });
export const ackWindowCall = (callId: string) => post('/api/windows/ack', { callId });
