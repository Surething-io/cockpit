/**
 * POST /api/snapshots/mark   body: { cwd: <abs path>, label?: string }
 *
 * Commits whatever is pending in `cwd` to its shadow-git snapshot repo and
 * returns `{ hash }` — the commit holding the tree as it is right now. An agent
 * takes a mark before editing; later `range-diff?base=<mark>&head=<new mark>`
 * shows exactly its own edits (the engineer's uncommitted and untracked work
 * is already inside the mark), and `restore` undoes them.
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
    const body = (yield* parseJsonRaw(req)) as { cwd?: unknown; label?: unknown };
    if (typeof body.cwd !== 'string' || !body.cwd) {
      return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'missing' }));
    }
    const label = typeof body.label === 'string' ? body.label : 'api';
    const svc = yield* SnapshotService;
    // The board link (PDR-0004): the project whose tree was marked.
    return ok({ ...(yield* svc.mark(body.cwd, label)), link: buildProjectLink(body.cwd) });
  })
);
