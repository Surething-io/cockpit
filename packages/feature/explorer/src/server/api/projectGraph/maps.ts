/**
 * GET /api/projectGraph/maps?cwd=<abs>&path=<dir>[&layers=<json>][&format=markdown]
 *   [&reach=false][&excludeTests=true][&test=<glob>…][&notTest=<glob>…][&explainTests=false]
 *
 * Architecture maps of one directory, outside in, in any language the index
 * parses: modules (folders), entry points with the functions they call
 * directly, imports between modules or declared layers with cycles, each
 * module's public API (what other modules import from it), and hotspots —
 * complexity and the functions that write each state. Only what
 * syntax settles; each item carries its definition site for an agent to go
 * deeper with callees / grep. `reach=true` adds multi-hop entry → write paths
 * (a lead: the call graph is incomplete).
 * `layers` is the repo's declared layering: `{"order":[…],"layers":{name:[globs]},"pure":[…]}`;
 * without it dependencies are drawn between modules, unordered — nothing is
 * guessed from directory names. JSON by default;
 * `format=markdown` renders the reviewer-facing text the rf skill reads.
 */
import { Effect } from 'effect';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '@cockpit/effect-core';
import { handler } from '@cockpit/effect-runtime/server';
import { validateCwd } from '../../files/shared';
import { getCodeIndex, withParsedSource } from '../../codeMap/projectGraph/codeIndex';
import { blankRanges, commentRanges } from '../../codeMap/projectGraph/comments';
import { indexQueryError, readIndexSource, type SourceContent } from '../../codeMap/projectGraph/indexFiles';
import { callTargets, edgesFromIndex, parseEdgesOptions } from '../../codeMap/projectGraph/edges';
import { buildArchitectureMaps, renderArchitectureMaps, type LayersSpec } from '../../codeMap/analytics/index';
import { nextRouteEntries } from '../../codeMap/analytics/nextRoutes';
import { assignModules, MANIFESTS } from '../../codeMap/analytics/modules';
import { publicApi } from '../../codeMap/analytics/publicApi';
import { createTestScope, filteredTestsNote, parseBoolParam } from '../../codeMap/projectGraph/testScope';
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
  const { options, layers, reach } = yield* Effect.try({
    try: () => ({ options: parseEdgesOptions(params), layers: parseLayers(params.get('layers')), reach: parseBoolParam(params, 'reach', false) }),
    catch: cause => indexQueryError(cause, 'Invalid maps parameters'),
  });
  const markdown = params.get('format') === 'markdown';
  const index = yield* Effect.tryPromise({
    try: () => getCodeIndex(cwd.abs),
    catch: cause => indexQueryError(cause, 'Maps export failed'),
  });
  const { files, filtered } = edgesFromIndex(index, options);
  // Comments blanked with the parse tree's ranges, so no pattern matches prose.
  // The indexed ranges belong to the indexed content: they are used only when
  // the file read now hashes the same. A file edited since — even to the same
  // length — has its ranges taken from a parse of what was read; a file the
  // index cannot parse now (too large, minified) is read as is.
  const withoutComments = (p: string, input: SourceContent) => {
    const indexed = index.files.get(p);
    if (indexed?.sourceHash === input.hash) return Effect.succeed(blankRanges(input.source, indexed.comments));
    return Effect.tryPromise(() => withParsedSource(p, input, ({ root }) => commentRanges(root))).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(ranges => (ranges ? blankRanges(input.source, ranges) : input.source)),
    );
  };
  // Pattern matching needs the source; read every scope file once, up front. An
  // unreadable file just contributes no entry points or writes. Next.js route
  // entries come from the index alone, so no file outside the scope is read.
  const sources = new Map(yield* Effect.all(
    files.map(f => f.path).map(p => Effect.tryPromise(() => readIndexSource(cwd.abs, p)).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap(input => (input ? withoutComments(p, input) : Effect.succeed(null))),
      Effect.map(text => [p, text] as const),
    )),
    { concurrency: 16 },
  ));
  // Packages: every folder above a scope file that holds a manifest.
  const dirs = new Set<string>();
  for (const f of files) for (let d = f.path.lastIndexOf('/'); d > 0; d = f.path.lastIndexOf('/', d - 1)) dirs.add(f.path.slice(0, d));
  const exists = (file: string) => Effect.tryPromise(() => access(file)).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  const hasManifest = (dir: string) => Effect.all(MANIFESTS.map(m => exists(path.join(cwd.abs, dir, m))), { concurrency: 'unbounded' })
    .pipe(Effect.map(found => found.some(Boolean)));
  const packages = new Set((yield* Effect.all(
    [...dirs].map(d => hasManifest(d).pipe(Effect.map(ok => (ok ? d : null)))),
    { concurrency: 32 },
  )).filter((d): d is string => d !== null));
  // The request's test policy decides what the maps see (contract C3): route
  // files and handler definitions here, every traversal node in the maps.
  // Files outside `path` are left out without counting, as edges does.
  const policy = createTestScope(options.tests);
  const excluded = (filePath: string) => options.tests.excludeTests && policy.isTest(filePath);
  const maps = buildArchitectureMaps({
    directory: options.directory, files, layers, readSource: p => sources.get(p) ?? null,
    routes: nextRouteEntries(index, excluded), outsideCalls: fn => callTargets(index, fn), excluded, reach, packages,
    moduleConstants: p => new Map((index.files.get(p)?.flatSymbols ?? [])
      .filter(s => s.kind === 'const' && !s.qualifiedName.includes('>'))
      .map(s => [s.qualifiedName, s.declLine] as const)),
    locate: fn => {
      const at = fn.indexOf('#');
      return index.files.get(fn.slice(0, at))?.symbolsByQname.get(fn.slice(at + 1))?.declLine;
    },
  });
  maps.publicApi = publicApi(index, assignModules(files.map(f => f.path), options.directory, packages), excluded);
  if (!markdown) return indexResponse(index, { ...maps, filtered });
  const notes = [filteredTestsNote(filtered), ...(filtered.testFiles ?? []).map(t => `- ${t.filePath} ← ${t.rule}`)];
  return withIndexHeaders(index, new Response(renderArchitectureMaps(maps, notes.filter((n): n is string => n !== null)), {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  }));
}));
