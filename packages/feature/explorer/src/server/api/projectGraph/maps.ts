/**
 * GET /api/projectGraph/maps?cwd=<abs>&path=<dir>[&layers=<json>][&format=markdown]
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
import { edgesFromIndex, parseEdgesOptions } from '../../codeMap/projectGraph/edges';
import { buildArchitectureMaps, renderArchitectureMaps, type LayersSpec } from '../../codeMap/analytics/index';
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
  const { files } = edgesFromIndex(index, options);
  // Pattern matching needs the source; read every scope file once, up front. An
  // unreadable file just contributes no entry points or writes.
  const sources = new Map(yield* Effect.all(
    files.map(f => Effect.tryPromise(() => readFile(path.join(cwd.abs, f.path), 'utf8')).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(text => [f.path, text] as const),
    )),
    { concurrency: 16 },
  ));
  const maps = buildArchitectureMaps({ directory: options.directory, files, layers, readSource: p => sources.get(p) ?? null });
  if (!markdown) return indexResponse(index, maps);
  return withIndexHeaders(index, new Response(renderArchitectureMaps(maps), {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  }));
}));
