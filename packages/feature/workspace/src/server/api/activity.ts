/**
 * GET /api/activity?limit=N&offset=M   (newest first; `total` counts the whole ledger)
 *
 * The activity ledger, newest first: every change a `cockpit` command made,
 * recorded by server.mjs at the request entry
 * (packages/shared/utils/src/activityLedger.mjs, PDR-0004). The board's
 * Activity view fetches it on open and on each `activity-appended` nudge.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { COCKPIT_DIR } from '@cockpit/shared-utils';
import { readActivityPage } from '@cockpit/shared-utils/activityLedger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_LIMIT = 2000;

export const GET = handler((req) =>
  Effect.gen(function* () {
    const raw = Number(new URL(req.url).searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(raw) ? Math.min(Math.max(1, Math.floor(raw)), MAX_LIMIT) : 200;
    const offsetRaw = Number(new URL(req.url).searchParams.get('offset') ?? 0);
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
    const { entries, total } = yield* Effect.promise(() => readActivityPage(COCKPIT_DIR, limit, offset));
    return ok({ entries, total, offset, truncated: offset + entries.length < total });
  }),
);
