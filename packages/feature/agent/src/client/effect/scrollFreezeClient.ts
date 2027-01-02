import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import type { FreezeReport } from '../mobile/scrollRescue';

/** Leave a record of a scroll freeze on this machine; nothing depends on it arriving. */
export const reportScrollFreeze = (report: FreezeReport) => Effect.tryPromise({
  try: async (signal) => {
    const response = await fetch('/api/mobile/scroll-freeze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(report),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  },
  catch: (cause) => new AppError({ message: 'Cannot record a scroll freeze', cause }),
});
