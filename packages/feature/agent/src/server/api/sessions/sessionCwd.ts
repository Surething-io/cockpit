/**
 * The project directory of a session, so a session can be addressed by its id
 * alone (PDR-0004: one handle per object). A `cwd` the caller gave wins; else a
 * live run knows its own cwd; else every engine's store is searched.
 *
 * Several directories holding the same id is an ambiguity the caller resolves
 * by passing `cwd`; none at all is a 404.
 */
import { Effect } from 'effect';
import { NotFoundError, ValidationError, type FSError } from '@cockpit/effect-core';
import { SessionSearchService } from '@cockpit/effect-services';
import { getRunInfo } from '../../sessionRunHub';

export const sessionCwd = (
  sessionId: string,
  given: string | null | undefined,
): Effect.Effect<string, NotFoundError | ValidationError | FSError, SessionSearchService> =>
  Effect.gen(function* () {
    if (given) return given;
    const live = getRunInfo(sessionId);
    if (live?.cwd) return live.cwd;
    const search = yield* SessionSearchService;
    const cwds = yield* search.locate(sessionId);
    if (cwds.length === 0) return yield* Effect.fail(new NotFoundError({ resource: 'session', id: sessionId }));
    if (cwds.length > 1) {
      return yield* Effect.fail(new ValidationError({
        field: 'cwd',
        reason: `session ${sessionId} exists in more than one project (${cwds.join(', ')}); pass cwd`,
      }));
    }
    return cwds[0];
  });

/** Like `sessionCwd`, but a `cwd` the caller gave must really hold the session. */
export const locateSession = (
  sessionId: string,
  given?: string,
): Effect.Effect<string, NotFoundError | ValidationError | FSError, SessionSearchService> =>
  Effect.gen(function* () {
    if (!given) return yield* sessionCwd(sessionId, undefined);
    if (getRunInfo(sessionId)?.cwd === given) return given;
    const search = yield* SessionSearchService;
    if ((yield* search.locate(sessionId)).includes(given)) return given;
    return yield* Effect.fail(new NotFoundError({ resource: 'session', id: `${sessionId} in ${given}` }));
  });
