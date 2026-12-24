/**
 * GET /api/sessions/search?q=<term>[&q=<term>|<alt>…][&cwd=<abs dir>][&since=<ISO date|epoch ms>][&limit=<n>][&offset=<n>]
 *
 * Alternatively pass changedFile=<path> (repeatable) and cwd=<project root>.
 * File searches use the transcript index and shadow git, bypassing text corpus sync.
 * Ranked hits are paged: `total` counts every match, `offset` + `limit` pick the page.
 *
 * Cross-project, cross-engine search over every past session's prompts and replies.
 * Brings the corpus up to date first (incremental; the very first call on a machine
 * extracts every transcript and can take several seconds), then searches it.
 * Backs the `/ss` skill. See SessionSearchService.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { ValidationError } from '@cockpit/effect-core';
import { SessionSearchService } from '@cockpit/effect-services';
import { parseSearchTerms, parseSince } from '../../../shared/sessionSearchQuery';
import { searchChangedFiles } from '../../../effect/sessionFileSearch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 30;

export const GET = handler((req) =>
  Effect.gen(function* () {
    const { searchParams } = new URL(req.url);
    const terms = parseSearchTerms(searchParams.getAll('q'));
    const files = searchParams.getAll('changedFile');
    if (files.length && searchParams.has('q')) {
      return yield* Effect.fail(new ValidationError({ field: 'changedFile', reason: 'use file paths or keywords separately' }));
    }
    if (!files.length && terms.length === 0) {
      return yield* Effect.fail(new ValidationError({ field: 'q', reason: 'missing' }));
    }
    const since = parseSince(searchParams.get('since'));
    if (since === null) {
      return yield* Effect.fail(new ValidationError({ field: 'since', reason: 'expected ISO date or epoch ms' }));
    }
    const limitRaw = Number(searchParams.get('limit'));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), MAX_LIMIT) : DEFAULT_LIMIT;
    const cwd = searchParams.get('cwd') || undefined;
    const offsetRaw = Number(searchParams.get('offset'));
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;

    if (files.length) return ok(yield* searchChangedFiles({ cwd, files, since, limit, offset }));

    const search = yield* SessionSearchService;
    const corpus = yield* search.sync;
    const { hits: results, total } = yield* search.searchPage({ terms, cwd, since, limit, offset });
    // `total` counts every matching session; this page is [offset, offset + results.length).
    return ok({ terms, results, total, offset, truncated: offset + results.length < total, corpus });
  })
);
