/**
 * GET /api/projectGraph/clones?cwd=<abs>&path=<dir>[&threshold=0.82][&minLines=4]
 *   [&minNodes=20][&limit=100][&offset=0][&excludeTests=true][&test=<glob>…][&notTest=<glob>…][&explainTests=false]
 *
 * Groups of functions / methods under `path` whose syntax trees have nearly the
 * same shape once local names and literals are dropped (Jaccard similarity of
 * structural fingerprints, see codeMap/analytics/clones.ts); `limit` counts
 * groups, `offset` skips that many (paging; `truncated` = more after this page). Candidates for a reviewer to read — never a merge instruction. Each file in scope is parsed
 * again on request: fingerprints are not kept in the index.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler } from '@cockpit/effect-runtime/server';
import { validateCwd } from '../../files/shared';
import { getCodeIndex, withParsedSource } from '../../codeMap/projectGraph/codeIndex';
import { indexQueryError, readIndexSource } from '../../codeMap/projectGraph/indexFiles';
import { relativeQueryPath } from '../../codeMap/projectGraph/queryFilters';
import { createTestScope, parseTestScope } from '../../codeMap/projectGraph/testScope';
import { computeFingerprints, findClonePairs, groupClonePairs, type CloneUnit } from '../../codeMap/analytics/index';
import { indexResponse } from './indexResponse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function numberParam(params: URLSearchParams, field: string, fallback: number, min: number, max: number, integer: boolean): number {
  const raw = params.get(field);
  if (raw === null || raw === '') return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) {
    throw new ValidationError({ field, reason: `expected ${integer ? 'an integer' : 'a number'} in [${min}, ${max}]` });
  }
  return v;
}

function parseClonesOptions(params: URLSearchParams) {
  return {
    directory: relativeQueryPath(params.get('path') ?? '.', 'path'),
    tests: parseTestScope(params),
    threshold: numberParam(params, 'threshold', 0.82, 0.5, 1, false),
    minLines: numberParam(params, 'minLines', 4, 1, 10_000, true),
    minNodes: numberParam(params, 'minNodes', 20, 1, 100_000, true),
    limit: numberParam(params, 'limit', 100, 1, 1000, true),
    offset: numberParam(params, 'offset', 0, 0, 1_000_000, true),
  };
}

export const GET = handler(req => Effect.gen(function* () {
  const params = new URL(req.url).searchParams;
  const cwd = yield* Effect.promise(() => validateCwd(params.get('cwd')));
  if (!cwd.ok) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: cwd.reason }));
  const options = yield* Effect.try({
    try: () => parseClonesOptions(params),
    catch: cause => indexQueryError(cause, 'Invalid clones parameters'),
  });
  const index = yield* Effect.tryPromise({
    try: () => getCodeIndex(cwd.abs),
    catch: cause => indexQueryError(cause, 'Clones export failed'),
  });
  const { directory } = options;
  const inScope = (p: string) => !directory || p === directory || p.startsWith(`${directory}/`);
  const tests = createTestScope(options.tests);
  const paths = [...index.files.keys()].filter(p => inScope(p) && !tests.skip(p)).sort();
  // A file that cannot be read or parsed now just contributes no functions.
  const perFile = yield* Effect.all(
    paths.map(p => Effect.tryPromise(async () => {
      const input = await readIndexSource(cwd.abs, p);
      if (!input) return [];
      return await withParsedSource(p, input, ({ root, flatSymbols }) =>
        computeFingerprints(root, p, flatSymbols, options)) ?? [];
    }).pipe(Effect.orElseSucceed((): CloneUnit[] => []))),
    { concurrency: 8 },
  );
  const units = perFile.flat();
  const pairs = yield* Effect.promise(() => findClonePairs(units, options.threshold));
  const groups = groupClonePairs(pairs);
  return indexResponse(index, {
    directory: directory || '.',
    threshold: options.threshold,
    functions: units.length,
    total: groups.length,
    offset: options.offset,
    truncated: options.offset + options.limit < groups.length,
    groups: groups.slice(options.offset, options.offset + options.limit),
    filtered: tests.filtered(),
  });
}));
