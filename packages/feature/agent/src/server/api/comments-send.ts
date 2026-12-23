/**
 * POST /api/comments/send { sessionId, cwd, ids? | filePath?, prompt?, queue?, clear? }
 *
 * The code comments of project `cwd` as one message into a session (`cockpit comment send`),
 * written as the "send to AI" buttons write it. All of them, or those named by `ids` or on
 * `filePath`. `clear` deletes the ones that were sent, once they were — never any other,
 * nor one edited while it was being sent.
 */
import { Effect } from 'effect';
import { NotFoundError, ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { DelegationService } from '@cockpit/effect-services';
import { commentsMessage, readComments, removeComments } from '@cockpit/feature-comments/server/lib/commentStore';
import { locateSession, sessionCwd } from './sessions/sessionCwd';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const invalid = (field: string, reason: string) => Effect.fail(new ValidationError({ field, reason }));

export const POST = handler((req) => Effect.gen(function* () {
  const body = ((yield* parseJsonRaw(req)) ?? {}) as Record<string, unknown>;
  const { sessionId, cwd, ids, filePath, prompt } = body;
  if (typeof sessionId !== 'string' || !sessionId) return yield* invalid('sessionId', 'missing');
  if (typeof cwd !== 'string' || !cwd) return yield* invalid('cwd', 'missing');
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string'))) return yield* invalid('ids', 'must be comment ids');
  if (filePath !== undefined && (typeof filePath !== 'string' || ids)) return yield* invalid('filePath', 'must be a path, without ids');
  if (prompt !== undefined && typeof prompt !== 'string') return yield* invalid('prompt', 'must be text');

  const all = yield* readComments(cwd);
  const wanted = ids as string[] | undefined;
  const missing = wanted?.filter((id) => !all.some((c) => c.id === id)) ?? [];
  if (missing.length) return yield* Effect.fail(new NotFoundError({ resource: 'comment', id: missing.join(', ') }));
  const comments = all
    .filter((c) => (wanted ? wanted.includes(c.id) : filePath === undefined || c.filePath === filePath))
    .sort((a, b) => a.createdAt - b.createdAt);
  if (!comments.length) return yield* invalid('cwd', `no comments ${filePath ? `on ${filePath} ` : ''}in ${cwd}; nothing was sent`);

  // An id that lives in several projects most likely means the one the comments are in.
  const target = yield* locateSession(sessionId, cwd).pipe(Effect.catchTag('NotFoundError', () => sessionCwd(sessionId, undefined)));
  const message = yield* commentsMessage(cwd, comments, { question: prompt ?? '', absolutePaths: target !== cwd });
  const delegation = yield* DelegationService;
  const parentRunId = req.headers.get('x-cockpit-run-id');
  const request = yield* delegation.validate(
    { cwd: target, sessionId, title: 'Code comments', prompt: message, ...(body.queue === true ? { queue: true } : {}) }, parentRunId);
  const receipt = yield* delegation.delegate(request, parentRunId);
  const sent = comments.map((c) => c.id);
  const cleared = body.clear === true ? yield* removeComments(cwd, comments) : 0;
  return ok({ ...receipt, comments: sent, cleared });
}).pipe(Effect.withSpan('agent.comments.send')));
