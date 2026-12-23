import { randomBytes } from 'node:crypto';
import { Effect } from 'effect';
import { FSError, PermissionError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { COCKPIT_DIR, REMOTE_ACCESS_CREDENTIALS_FILE, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import { accessSettings, hasExternalAccessToken } from '@cockpit/shared-utils/remoteAccess';
import { canRestartInPlace } from '../../../../../../bin/update-control.mjs';

type AccessSettings = Awaited<ReturnType<typeof accessSettings>>;

const privateResponse = (value: AccessSettings | null) =>
  Effect.gen(function* () {
    const response = ok(value && { ...value, canRestart: yield* Effect.promise(() => canRestartInPlace()) });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  });

export const GET = handler((req) =>
  Effect.gen(function* () {
    if (req.headers.get('x-cockpit-local') !== '1') return yield* privateResponse(null);
    const settings = yield* Effect.tryPromise({
      try: () => accessSettings(COCKPIT_DIR),
      catch: (cause) => new FSError({ op: 'read', path: REMOTE_ACCESS_CREDENTIALS_FILE, cause }),
    });
    return yield* privateResponse(settings);
  }),
);

export const POST = handler((req) =>
  Effect.gen(function* () {
    if (req.headers.get('x-cockpit-local') !== '1' || hasExternalAccessToken()) {
      return yield* new PermissionError({ action: 'generate', resource: 'remote access token' });
    }

    const settings = yield* Effect.tryPromise({
      try: () => withFileLock(REMOTE_ACCESS_CREDENTIALS_FILE, async () => {
        const previous = await accessSettings(COCKPIT_DIR);
        // Keep a pending credential stable across retries and multiple tabs.
        if (previous.pending) return previous;
        const token = randomBytes(32).toString('hex');
        await writeJsonFile(REMOTE_ACCESS_CREDENTIALS_FILE, { token });
        return { ...previous, token, pending: true };
      }),
      catch: (cause) => new FSError({ op: 'write', path: REMOTE_ACCESS_CREDENTIALS_FILE, cause }),
    });
    return yield* privateResponse(settings);
  }),
);
