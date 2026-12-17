import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { AppError, ValidationError } from '@cockpit/effect-core';
import { getSessionPullRequests } from '../state/globalState';

/**
 * POST { cwd, sessionId } → { pullRequests } — the PRs this one session opened,
 * for the chip row at the top-left of its message area. The same transcript
 * index the PR board reads, without loading every other session.
 */
export const POST = handler((req) => Effect.gen(function* () {
  const body = (yield* parseJsonRaw(req)) as { cwd?: unknown; sessionId?: unknown };
  if (typeof body.cwd !== 'string' || !body.cwd) {
    return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'cwd is required' }));
  }
  if (typeof body.sessionId !== 'string' || !body.sessionId) {
    return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'sessionId is required' }));
  }
  const { cwd, sessionId } = body;
  const pullRequests = yield* Effect.tryPromise({
    try: () => getSessionPullRequests(cwd, sessionId),
    catch: (cause) => new AppError({ message: 'Cannot read session pull requests', cause }),
  });
  return ok({ pullRequests });
}).pipe(Effect.withSpan('agent.session.pullRequests')));
