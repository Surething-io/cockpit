/**
 * GET /api/overview/news?since=<cursor>&kind=<kind>…
 *
 * The overview items that need the user and that the holder of `since` was not
 * told about yet; without `since`, all of them. Answers at once with
 * `{ items, cursor, forgotten }` (server/overviewNews.ts) — `cockpit overview
 * wait` owns the waiting, so a server restart does not end it.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { NEWS_KINDS, newsSince, type NewsKind } from '../overviewNews';
import { overviewItems } from '../overview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler((req) =>
  Effect.gen(function* () {
    const params = new URL(req.url).searchParams;
    const kinds = params.getAll('kind');
    const wrong = kinds.find((k) => !(NEWS_KINDS as readonly string[]).includes(k));
    if (wrong !== undefined) {
      return yield* Effect.fail(new ValidationError({ field: 'kind', reason: `"${wrong}" is not one of ${NEWS_KINDS.join(', ')}` }));
    }
    const items = yield* overviewItems;
    return ok(newsSince(items, params.get('since'), kinds.length ? kinds as NewsKind[] : undefined));
  })
);
