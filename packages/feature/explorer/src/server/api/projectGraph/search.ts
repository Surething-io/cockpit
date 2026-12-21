import { indexResponse } from "./indexResponse"
import { indexQueryError } from "@cockpit/feature-explorer/server/codeMap/projectGraph/indexFiles"
/**
 * /api/projectGraph/search — P8+ migration
 *
 * Query params:
 *   cwd              — absolute project path (validated)
 *   q                — search query; separator/case-folded before
 *                      matching, so `user_profile` / `userProfile` /
 *                      `user-profile` / `USER_PROFILE` all hit the
 *                      same indexed names
 *   limit            — per-category cap (1–500, default 50)
 *   path             — project-relative directory, including descendants
 *   excludeTests     — default true: drops test files from every category;
 *                      `filtered.tests` counts the test files that would have
 *                      matched. test / notTest / explainTests: see
 *                      codeMap/projectGraph/testScope.ts
 *   Ranking          — raw exact, normalized exact, prefix, then substring;
 *                      all eligible candidates are scanned before selection
 *   includeLiterals  — when true/1, also search identifier-shaped
 *                      string literals harvested from source. Surfaces
 *                      tool names / event names / config keys / route
 *                      paths that live only as string literals (e.g.
 *                      `name: "user_profile"`) and would otherwise be
 *                      invisible to symbol-only search. Off by default
 *                      to keep Cmd+K palette responses lean.
 */
import { Effect } from "effect"
import { MAX_SEARCH_WINDOW, searchIndex } from "@cockpit/feature-explorer/server/codeMap/projectGraph/queries"
import { getCodeIndex } from "@cockpit/feature-explorer/server/codeMap/projectGraph/codeIndex"
import { validateCwd } from "@cockpit/feature-explorer/server/files/shared"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { ValidationError } from "@cockpit/effect-core"
import { relativeQueryPath } from "../../codeMap/projectGraph/queryFilters"
import { createTestScope, parseBoolParam, parseTestScope } from "../../codeMap/projectGraph/testScope"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = handler((req) =>
  Effect.gen(function* () {
    const sp = new URL(req.url).searchParams
    const cwdParam = sp.get("cwd")
    const q = sp.get("q") ?? ""
    const limit = Math.min(
      Math.max(parseInt(sp.get("limit") ?? "50", 10) || 50, 1),
      500
    )
    // Paging: each category keeps its best offset + limit, then drops the first offset.
    const offset = Math.min(Math.max(parseInt(sp.get("offset") ?? "0", 10) || 0, 0), MAX_SEARCH_WINDOW - limit)
    const filters = yield* Effect.try({
      try: () => {
        const directory = relativeQueryPath(sp.get("path") ?? ".", "path")
        return { directory, tests: parseTestScope(sp), includeLiterals: parseBoolParam(sp, "includeLiterals", false) }
      },
      catch: cause => indexQueryError(cause, "Invalid search filters"),
    })
    const cwdCheck = yield* Effect.promise(() => validateCwd(cwdParam))
    if (!cwdCheck.ok) {
      return yield* Effect.fail(
        new ValidationError({ field: "cwd", reason: cwdCheck.reason })
      )
    }
    const cwd = cwdCheck.abs
    const { includeLiterals } = filters
    if (q.trim().length < 1) {
      return ok(
        includeLiterals
          ? { files: [], symbols: [], literals: [], filtered: { tests: 0 } }
          : { files: [], symbols: [], filtered: { tests: 0 } }
      )
    }
    const result = yield* Effect.tryPromise({
      try: async () => {
        const index = await getCodeIndex(cwd)
        const tests = createTestScope(filters.tests)
        const hits = searchIndex(index, q, limit, { includeLiterals, directory: filters.directory, tests, offset })
        return indexResponse(index, { ...hits, offset, filtered: tests.filtered() })
      },
      catch: (cause) =>
        indexQueryError(cause, "Search failed"),
    })
    return result
  })
)
