/**
 * GET /api/projectGraph/edges?cwd=<abs>&path=<dir>
 *   [&excludeTests=true][&test=<glob>…][&notTest=<glob>…][&explainTests=false]
 *
 * Import and cross-file call edges for every file under `path`, plus the files
 * outside it that import each one. Language-neutral (whatever the index
 * parses); consumed by the rf skill's architecture maps. Test files follow the
 * shared policy in codeMap/projectGraph/testScope.ts; `filtered` counts them.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler } from '@cockpit/effect-runtime/server';
import { validateCwd } from '../../files/shared';
import { getCodeIndex } from '../../codeMap/projectGraph/codeIndex';
import { indexQueryError } from '../../codeMap/projectGraph/indexFiles';
import { edgesFromIndex, parseEdgesOptions } from '../../codeMap/projectGraph/edges';
import { indexResponse } from './indexResponse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(req => Effect.gen(function* () {
  const params = new URL(req.url).searchParams;
  const cwd = yield* Effect.promise(() => validateCwd(params.get('cwd')));
  if (!cwd.ok) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: cwd.reason }));
  const options = yield* Effect.try({
    try: () => parseEdgesOptions(params),
    catch: cause => indexQueryError(cause, 'Invalid edges filters'),
  });
  return yield* Effect.tryPromise({
    try: async () => {
      const index = await getCodeIndex(cwd.abs);
      return indexResponse(index, edgesFromIndex(index, options));
    },
    catch: cause => indexQueryError(cause, 'Edges export failed'),
  });
}));
