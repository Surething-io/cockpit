/**
 * GET /api/projectGraph/crap?cwd=<abs>&path=<dir>[&coverage=<report>]…
 *   [&limit=100][&offset=0][&excludeTests=true][&test=<glob>…][&notTest=<glob>…][&explainTests=false]
 *
 * Per-function cyclomatic complexity, test coverage and CRAP score
 * (CC² × (1 − coverage)³ + CC) for every function under `path`, worst first;
 * `limit` / `offset` page through them (`truncated` = more after this page).
 * Coverage comes from reports that already exist — this never runs tests.
 * `coverage` (repeatable; absolute or cwd-relative) names the reports; without
 * it the usual locations are tried (see REPORT_CANDIDATES). LCOV and Go
 * coverprofile. No report → complexity only, coverage and crap null. Report
 * paths that fit several project files are listed in `ambiguous`, not guessed.
 */
import { Effect } from 'effect';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '@cockpit/effect-core';
import { handler } from '@cockpit/effect-runtime/server';
import { validateCwd } from '../../files/shared';
import { getCodeIndex } from '../../codeMap/projectGraph/codeIndex';
import { indexQueryError } from '../../codeMap/projectGraph/indexFiles';
import { relativeQueryPath } from '../../codeMap/projectGraph/queryFilters';
import { createTestScope, parseTestScope } from '../../codeMap/projectGraph/testScope';
import { functionCrap, matchCoverageFiles, mergeFileCoverage, parseCoverage, type FileCoverage } from '../../codeMap/analytics/index';
import { indexResponse } from './indexResponse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Where test runners put reports by default (vitest / jest / c8, coverage.py
 *  `coverage lcov`, Go, and crapper's own layout). */
const REPORT_CANDIDATES = [
  'coverage/lcov.info', 'lcov.info', 'coverage.lcov',
  'cover.out', 'coverage.out',
  'target/coverage/typescript/lcov.info', 'target/coverage/python/lcov.info',
  'target/coverage/rust/lcov.info', 'target/coverage/go/coverage.out',
];

function parseCrapOptions(params: URLSearchParams) {
  const rawLimit = params.get('limit');
  const limit = rawLimit ? Number(rawLimit) : 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new ValidationError({ field: 'limit', reason: 'expected an integer in [1, 5000]' });
  const offset = Number(params.get('offset') || 0);
  if (!Number.isInteger(offset) || offset < 0) throw new ValidationError({ field: 'offset', reason: 'expected a whole number' });
  return {
    directory: relativeQueryPath(params.get('path') ?? '.', 'path'),
    tests: parseTestScope(params),
    reports: params.getAll('coverage').filter(Boolean),
    limit,
    offset,
  };
}

interface ReportInfo { path: string; mtime: number; files: number }

export const GET = handler(req => Effect.gen(function* () {
  const params = new URL(req.url).searchParams;
  const cwd = yield* Effect.promise(() => validateCwd(params.get('cwd')));
  if (!cwd.ok) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: cwd.reason }));
  const options = yield* Effect.try({
    try: () => parseCrapOptions(params),
    catch: cause => indexQueryError(cause, 'Invalid crap parameters'),
  });
  // Named reports must exist; candidates are optional.
  const named = options.reports.length > 0;
  const loaded = yield* Effect.all(
    (named ? options.reports : REPORT_CANDIDATES).map(p => {
      const abs = path.resolve(cwd.abs, p);
      const read = Effect.tryPromise({
        try: async () => {
          const info = await stat(abs);
          return { abs, text: await readFile(abs, 'utf8'), mtime: info.mtimeMs };
        },
        catch: () => new ValidationError({ field: 'coverage', reason: `cannot read ${p}` }),
      });
      return named ? read : read.pipe(Effect.orElseSucceed(() => null));
    }),
    { concurrency: 4 },
  );
  // Reports first, index second: a source saved in between then shows up as
  // newer than its report (staleFiles) instead of being matched to the
  // function ranges of an index taken before the edit.
  const index = yield* Effect.tryPromise({
    try: () => getCodeIndex(cwd.abs),
    catch: cause => indexQueryError(cause, 'CRAP export failed'),
  });

  const { directory } = options;
  const inScope = (p: string) => !directory || p === directory || p.startsWith(`${directory}/`);
  const projectFiles = [...index.files.keys()];
  // Each report is matched on its own: its paths share one base, and every
  // covered file remembers the oldest report that covered it, for staleness.
  const coverage = new Map<string, FileCoverage>();
  const reportedAt = new Map<string, number>();
  const reports: ReportInfo[] = [];
  const ambiguous: string[] = [];
  let unmatched = 0;
  let external = 0;
  for (const r of loaded) {
    if (!r) continue;
    const one = parseCoverage(r.text);
    const matched = matchCoverageFiles(one, cwd.abs, projectFiles);
    for (const [file, cov] of matched.files) {
      const into = coverage.get(file);
      if (into) mergeFileCoverage(into, cov); else coverage.set(file, cov);
      reportedAt.set(file, Math.min(reportedAt.get(file) ?? Infinity, r.mtime));
    }
    unmatched += matched.unmatched;
    external += matched.external;
    ambiguous.push(...matched.ambiguous);
    const rel = path.relative(cwd.abs, r.abs);
    // Project paths are '/'-separated on every platform, like every other path cg returns.
    const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    reports.push({ path: inside ? rel.split(path.sep).join('/') : r.abs, mtime: r.mtime, files: one.size });
  }

  const tests = createTestScope(options.tests);
  const scoped = [...index.files].filter(([filePath]) => inScope(filePath) && !tests.skip(filePath));
  // Edited after the report that covered it → its lines may have moved. Asked
  // of the file system, not the index: the index keeps the mtime of the content
  // it first parsed, so a file changed and changed back (A → report on B → A)
  // would look untouched. Only covered files are asked; a missing one is stale.
  const staleFiles = (yield* Effect.all(
    scoped.filter(([filePath]) => reportedAt.has(filePath)).map(([filePath]) =>
      Effect.tryPromise(() => stat(path.join(cwd.abs, filePath))).pipe(
        Effect.map(info => info.mtimeMs > reportedAt.get(filePath)!),
        Effect.orElseSucceed(() => true),
        Effect.map(stale => (stale ? [filePath] : [])),
      )),
    { concurrency: 16 },
  )).flat();
  const functions = [];
  for (const [filePath, f] of scoped) {
    for (const fn of functionCrap(f.flatSymbols, coverage.get(filePath))) functions.push({ filePath, ...fn });
  }
  functions.sort((a, b) => (b.crap ?? -1) - (a.crap ?? -1) || b.complexity - a.complexity
    || a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine);
  return indexResponse(index, {
    directory: directory || '.',
    reports,
    unmatched,
    external,
    ambiguous: [...new Set(ambiguous)].sort(),
    measured: functions.filter(f => f.coverage !== null).length,
    total: functions.length,
    offset: options.offset,
    truncated: options.offset + options.limit < functions.length,
    staleFiles: staleFiles.sort(),
    functions: functions.slice(options.offset, options.offset + options.limit),
    filtered: tests.filtered(),
  });
}));
