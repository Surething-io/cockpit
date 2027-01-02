import { dirname } from 'node:path';
import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import { rewriteTranscript } from '../server/transcriptWrite';
import { readPiEntries } from './piSessionLive';

/** Caller owns the session writer lease before any read, migration or SDK open. */
export const openPiSessionForWrite = (path: string) => Effect.gen(function* () {
  const { entries, legacyIds } = yield* readPiEntries(path);
  return yield* Effect.tryPromise({
    try: async () => {
      if (legacyIds) await rewriteTranscript(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      const { SessionManager } = await import('@earendil-works/pi-coding-agent');
      // Without the folder, Pi would write a fork to its own default one, outside Cockpit's store.
      return SessionManager.open(path, dirname(path));
    },
    catch: (cause) => new AppError({ message: `Cannot open Pi session for writing ${path}`, cause }),
  });
});
