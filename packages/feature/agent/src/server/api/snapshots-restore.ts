/**
 * POST /api/snapshots/restore   body: { cwd: <abs path>, base: <hash>, files?: string[] }
 *
 * Puts the working tree of `cwd` back to snapshot `base` (a mark), for the
 * files changed since — or only `files` (cwd-relative). Changed files are
 * rewritten, files created since `base` are deleted; nothing else is touched.
 * Returns `{ base, before, restored: [{ path, action }], head }`; `before` is a
 * mark of the tree right before, so restoring the same files from it undoes this.
 *
 * Pass `files` when anyone else may have edited the tree since the mark: a
 * restore without it also reverts their changes to the same files.
 */
import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { ValidationError } from '@cockpit/effect-core';
import { SnapshotService } from '@cockpit/effect-services';
import { buildProjectLink } from '@cockpit/shared-utils/sessionLink';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { cwd?: unknown; base?: unknown; files?: unknown };
    if (typeof body.cwd !== 'string' || !body.cwd) {
      return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'missing' }));
    }
    if (typeof body.base !== 'string' || !body.base) {
      return yield* Effect.fail(new ValidationError({ field: 'base', reason: 'missing' }));
    }
    if (body.files !== undefined && (!Array.isArray(body.files) || !body.files.every((f) => typeof f === 'string'))) {
      return yield* Effect.fail(new ValidationError({ field: 'files', reason: 'must be an array of paths' }));
    }
    const svc = yield* SnapshotService;
    // The board link (PDR-0004): the project whose files were put back.
    return ok({ ...(yield* svc.restore(body.cwd, body.base, body.files as string[] | undefined)), link: buildProjectLink(body.cwd) });
  })
);
