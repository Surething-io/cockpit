import { editGrokTurn } from '../../../effect/grokNativeSessionLive';
import { editAgyTurn } from '../../../effect/agyNativeSessionLive';
import { isPiSessionPath } from '@cockpit/shared-utils';
import { deletePiTurn } from '../../../effect/piSessionEditLive';
import { readFile } from 'fs/promises';
import { Effect } from 'effect';
import { withFileLock } from '@cockpit/shared-utils';
import { dynamicHandler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { FSError, NotFoundError, ValidationError } from '@cockpit/effect-core';
import { beginTranscriptEdit, deleteRunRecoveryTurns } from '../../sessionRunHub';
import { resolveSessionPath } from './sessionStore';
import { rewriteTranscript } from '../../transcriptWrite';
import { deleteClaudeTurnLines } from './deleteTurnLines';
import { deleteCodexTurnLines } from './codexFork';
import { removeClaudeContextUsage } from '../../context/claudeContextStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface DeleteTurnRequestBody {
  cwd: string;
  messageUuid: string;
}

/** DELETE: permanently remove the question, answer and tool records in one turn. */
export const DELETE = dynamicHandler<
  { sessionId: string },
  FSError | NotFoundError | ValidationError
>((req, { sessionId }) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as DeleteTurnRequestBody;
    if (!body.cwd) {
      return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'missing' }));
    }
    if (!body.messageUuid) {
      return yield* Effect.fail(new ValidationError({ field: 'messageUuid', reason: 'missing' }));
    }
    const store = yield* Effect.promise(() => resolveSessionPath(body.cwd, sessionId));
    if (!store) {
      return yield* Effect.fail(new NotFoundError({ resource: 'session', id: sessionId }));
    }

    // Hold the session's writer lease for the whole read → filter → write: a turn starting
    // mid-edit would have its engine append lines that the write-back then overwrites (the
    // engine does not take our file lock).
    const endEdit = beginTranscriptEdit(sessionId);
    if (!endEdit) {
      return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'session is running' }));
    }

    const result = yield* (store.engine === 'grok' || store.engine === 'agy'
      ? (store.engine === 'agy' ? editAgyTurn : editGrokTurn)(body.cwd, sessionId, body.messageUuid, 'delete').pipe(Effect.map((result) => result ?? { targetMissed: true, deletedLineCount: 0 }))
      : isPiSessionPath(store.sessionPath)
      ? deletePiTurn(store.sessionPath, body.messageUuid).pipe(Effect.mapError((cause) => cause instanceof ValidationError ? cause : new FSError({ path: store.sessionPath, op: 'write', cause })))
      : Effect.tryPromise({
      try: () => withFileLock(store.sessionPath, async () => {
        const text = await readFile(store.sessionPath, 'utf-8');
        const originalLines = text.split('\n').filter((line) => line.length > 0);
        const deleted = store.engine === 'codex'
          ? deleteCodexTurnLines(originalLines, body.messageUuid)
          : deleteClaudeTurnLines(originalLines, body.messageUuid);
        if (!deleted.targetMissed) {
          await rewriteTranscript(
            store.sessionPath,
            deleted.newLines.length > 0 ? `${deleted.newLines.join('\n')}\n` : '',
          );
        }
        return deleted;
      }),
      catch: (cause) => new FSError({ path: store.sessionPath, op: 'write', cause }),
    })).pipe(
      Effect.tap((deleted) => Effect.sync(() => {
        if (!deleted.targetMissed && 'recoveryDeletion' in deleted && deleted.recoveryDeletion) {
          deleteRunRecoveryTurns(sessionId, deleted.recoveryDeletion);
        }
      })),
      Effect.ensuring(Effect.sync(endEdit)),
    );

    if (result.targetMissed) {
      return yield* Effect.fail(new NotFoundError({ resource: 'message', id: body.messageUuid }));
    }
    // The captured context snapshot still describes the deleted turn; drop it so the
    // inspector falls back to the transcript until the next turn captures a fresh one.
    if (store.engine === 'claude') {
      yield* removeClaudeContextUsage(body.cwd, sessionId).pipe(
        Effect.catchAll((error) => Effect.logWarning('Cannot drop stale context snapshot', error)),
      );
    }

    return ok({ success: true, deletedLineCount: result.deletedLineCount,
      recoveryDeletion: 'recoveryDeletion' in result ? result.recoveryDeletion : undefined });
  })
);
