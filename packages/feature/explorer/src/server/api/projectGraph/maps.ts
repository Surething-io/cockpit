/**
 * GET /api/projectGraph/maps?cwd=<abs>&path=<dir>[&layers=<json>][&format=markdown]
 *   [&excludeTests=true][&test=<glob>…][&notTest=<glob>…][&explainTests=false]
 *
 * Three architecture maps of one directory (imports between layers with cycles,
 * entry point → writes, state ← writers), in any language the index parses.
 * `layers` is the repo's declared layering: `{"order":[…],"layers":{name:[globs]},"pure":[…]}`;
 * without it layers are guessed from directory names. JSON by default;
 * `format=markdown` renders the reviewer-facing text the rf skill reads.
 */
import { Effect } from 'effect';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '@cockpit/effect-core';
import { handler } from '@cockpit/effect-runtime/server';
import { validateCwd } from '../../files/shared';
import { getCodeIndex } from '../../codeMap/projectGraph/codeIndex';
import { indexQueryError } from '../../codeMap/projectGraph/indexFiles';
import { callTargets, edgesFromIndex, parseEdgesOptions } from '../../codeMap/projectGraph/edges';
import { buildArchitectureMaps, renderArchitectureMaps, type LayersSpec } from '../../codeMap/analytics/index';
import { nextRouteEntries } from '../../codeMap/analytics/nextRoutes';
import { createTestScope, filteredTestsNote } from '../../codeMap/projectGraph/testScope';
import { indexResponse, withIndexHeaders } from './indexResponse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseLayers(raw: string | null): LayersSpec | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw new ValidationError({ field: 'layers', reason: 'not JSON' }); }
  const spec = v as Partial<LayersSpec>;
  const strings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === 'string');
  if (!spec || !strings(spec.order) || typeof spec.layers !== 'object' || spec.layers === null
    || !Object.values(spec.layers).every(strings) || (spec.pure !== undefined && !strings(spec.pure))) {
    throw new ValidationError({ field: 'layers', reason: 'expected {order: string[], layers: {name: string[]}, pure?: string[]}' });
  }
  return spec as LayersSpec;
}

export const GET = handler(req => Effect.gen(function* () {
  const params = new URL(req.url).searchParams;
  const cwd = yield* Effect.promise(() => validateCwd(params.get('cwd')));
  if (!cwd.ok) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: cwd.reason }));
  const { options, layers } = yield* Effect.try({
    try: () => ({ options: parseEdgesOptions(params), layers: parseLayers(params.get('layers')) }),
    catch: cause => indexQueryError(cause, 'Invalid maps parameters'),
  });
  const markdown = params.get('format') === 'markdown';
  const index = yield* Effect.tryPromise({
    try: () => getCodeIndex(cwd.abs),
    catch: cause => indexQueryError(cause, 'Maps export failed'),
  });
  const { files, filtered } = edgesFromIndex(index, options);
  // Pattern matching needs the source; read every scope file once, up front. An
  // unreadable file just contributes no entry points or writes. Next.js route
  // entries come from the index alone, so no file outside the scope is read.
  const sources = new Map(yield* Effect.all(
    files.map(f => f.path).map(p => Effect.tryPromise(() => readFile(path.join(cwd.abs, p), 'utf8')).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(text => [p, text] as const),
    )),
    { concurrency: 16 },
  ));
  // The request's test policy decides what the maps see (contract C3): route
  // files and handler definitions here, every traversal node in the maps.
  // Files outside `path` are left out without counting, as edges does.
  const policy = createTestScope(options.tests);
  const excluded = (filePath: string) => options.tests.excludeTests && policy.isTest(filePath);
  const maps = buildArchitectureMaps({
    directory: options.directory, files, layers, readSource: p => sources.get(p) ?? null,
    routes: nextRouteEntries(index, excluded), outsideCalls: fn => callTargets(index, fn), excluded,
  });
  if (!markdown) return indexResponse(index, { ...maps, filtered });
  const notes = [filteredTestsNote(filtered), ...(filtered.testFiles ?? []).map(t => `- ${t.filePath} ← ${t.rule}`)];
  return withIndexHeaders(index, new Response(renderArchitectureMaps(maps, notes.filter((n): n is string => n !== null)), {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  }));
}));
