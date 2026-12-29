/**
 * GitService — Effect wrapper around `git status` and related porcelain commands.
 *
 * Contract (EFFECT.md):
 * - §2: child_process.exec failures map to AppError + cause; non-git-repo → ValidationError.
 * - §4: Service Tag + Live in this single file.
 * - §11: business functions carry explicit Effect<A, E> return types.
 */
import { execFile } from "child_process"
import { promisify } from "util"
import { Context, Effect, Layer } from "effect"
import { AppError, ValidationError } from "@cockpit/effect-core"
import { fromRepoPath, parsePrefix, SHOW_PREFIX_ARGS } from "./gitPaths"
import { countNewFileLines, resolveInRepo } from "./untrackedLines"

const execFileAsync = promisify(execFile)

// ─────────────────────────────────────────────────────────
// Data model — wire-compatible GitStatusResponse.
// ─────────────────────────────────────────────────────────

export interface GitFileStatus {
  /** Relative to `cwd`, not to the repository root — see gitPaths.ts. */
  path: string
  status: "added" | "modified" | "deleted" | "renamed" | "untracked"
  oldPath?: string
  additions?: number
  deletions?: number
}

export interface GitStatusResponse {
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
  /**
   * Paths git ignores, relative to `cwd`, no trailing slash. A wholly ignored
   * directory is one entry that stands for everything below it; "" means `cwd`
   * itself is ignored.
   */
  ignored: string[]
  cwd: string
}

// ─────────────────────────────────────────────────────────
// Pure helpers (EFFECT.md §0 exception: pure computation stays non-Effect).
// ─────────────────────────────────────────────────────────

function getStatusFromCode(code: string): GitFileStatus["status"] {
  switch (code) {
    case "A":
      return "added"
    case "M":
      return "modified"
    case "D":
      return "deleted"
    case "R":
      return "renamed"
    case "?":
      return "untracked"
    default:
      return "modified"
  }
}

/**
 * Parse `status --porcelain=v1 -z`: `XY <path>` records, where a rename or copy
 * is followed by one more record holding the old path. `-z` leaves names
 * unquoted, so spaces, quotes and " -> " in a name need no special care.
 */
function parseGitStatus(output: string, prefix: string): {
  staged: GitFileStatus[]
  unstaged: GitFileStatus[]
} {
  const staged: GitFileStatus[] = []
  const unstaged: GitFileStatus[] = []
  const records = output.split("\0")

  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (record.length < 4) continue
    const indexStatus = record[0]
    const workTreeStatus = record[1]
    const filePath = fromRepoPath(prefix, record.slice(3))

    let oldPath: string | undefined
    if (/[RC]/.test(record.slice(0, 2))) {
      oldPath = fromRepoPath(prefix, records[++i])
    }

    if (indexStatus !== " " && indexStatus !== "?") {
      staged.push({
        path: filePath,
        status: getStatusFromCode(indexStatus),
        oldPath,
      })
    }

    if (workTreeStatus !== " ") {
      // A nested repository is reported as a bare directory: nothing to diff.
      if (record.endsWith("/")) continue
      if (workTreeStatus === "?") {
        unstaged.push({ path: filePath, status: "untracked" })
      } else {
        unstaged.push({ path: filePath, status: getStatusFromCode(workTreeStatus) })
      }
    }
  }

  return { staged, unstaged }
}

/** Parse NUL-separated `ls-files --directory` output ("./" is the cwd itself). */
function parseIgnored(output: string): string[] {
  return output
    .split("\0")
    .filter(Boolean)
    .map((p) => (p === "./" ? "" : p.replace(/\/$/, "")))
}

function parseNumstat(
  output: string
): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>()
  const lines = output.split("\n").filter((line) => line.trim())
  for (const line of lines) {
    const parts = line.split("\t")
    if (parts.length < 3) continue
    const [addRaw, delRaw, ...rest] = parts
    let path = rest.join("\t")
    if (path.startsWith('"') && path.endsWith('"')) {
      path = path.slice(1, -1)
    }
    const renameMatch = path.match(/^(.*)\{(.*) => (.*)\}(.*)$/)
    if (renameMatch) {
      path = `${renameMatch[1]}${renameMatch[3]}${renameMatch[4]}`.replace(
        /\/+/g,
        "/"
      )
    } else if (path.includes(" => ")) {
      // Rename with no shared prefix/suffix: "old/path => new/path".
      path = path.slice(path.lastIndexOf(" => ") + 4)
    }
    // Binary files report "-" / "-"; keep them as 0/0 so the row still
    // carries a stat instead of silently showing nothing.
    map.set(path, {
      additions: Number.parseInt(addRaw, 10) || 0,
      deletions: Number.parseInt(delRaw, 10) || 0,
    })
  }
  return map
}

// ─────────────────────────────────────────────────────────
// Service Tag (§4)
// ─────────────────────────────────────────────────────────

export interface GitService {
  readonly status: (
    cwd: string
  ) => Effect.Effect<GitStatusResponse, AppError | ValidationError>
}

export const GitService = Context.GenericTag<GitService>("@cockpit/GitService")

// ─────────────────────────────────────────────────────────
// Adapter — wrap exec, map failures to AppError (EFFECT.md §9).
// ─────────────────────────────────────────────────────────

/** A pattern like `*.o` lists files one by one, which can pass execFile's 1 MB default. */
const IGNORED_MAX_BUFFER = 32 * 1024 * 1024

const runGit = (
  args: string[],
  cwd: string,
  maxBuffer?: number
): Effect.Effect<string, AppError> =>
  Effect.tryPromise({
    try: () => execFileAsync("git", args, { cwd, maxBuffer }).then((r) => r.stdout),
    catch: (cause) =>
      new AppError({ message: `git command failed: git ${args.join(" ")}`, cause }),
  })

const checkIsRepo = (cwd: string): Effect.Effect<void, ValidationError> =>
  runGit(["rev-parse", "--git-dir"], cwd).pipe(
    Effect.mapError(
      () =>
        new ValidationError({
          field: "cwd",
          reason: "not a git repository",
        })
    ),
    Effect.asVoid
  )

// ─────────────────────────────────────────────────────────
// Live implementation
// ─────────────────────────────────────────────────────────

export const GitServiceLive = Layer.succeed(
  GitService,
  GitService.of({
    status: (cwd) =>
      Effect.gen(function* () {
        // logDebug, not logInfo: this runs on every file-watcher tick (~every
        // 90s per open project) and the pair below accounted for 99.5% of
        // cockpit.log — 153k of 154k lines over 84 days, burying the WARNs that
        // actually explain failures. The enclosing Effect.withSpan("git.status")
        // already carries the same name, cwd and duration for tracing, so this
        // is only useful when deliberately debugging: COCKPIT_LOG_LEVEL=debug.
        yield* Effect.logDebug("git.status start").pipe(
          Effect.annotateLogs("cwd", cwd)
        )

        // 1. Verify this is a git repository.
        yield* checkIsRepo(cwd)

        // 2. Read porcelain status output, limited to the project directory: in
        //    a repository holding several projects, "discard all" here must not
        //    reach the others' files.
        const [prefix, stdout] = yield* Effect.all(
          [
            runGit(SHOW_PREFIX_ARGS, cwd).pipe(Effect.map(parsePrefix)),
            runGit(["status", "--porcelain=v1", "-z", "-u", "--", "."], cwd),
          ],
          { concurrency: "unbounded" }
        )
        const { staged, unstaged } = parseGitStatus(stdout, prefix)

        // 3. Fetch both numstats and the ignored paths concurrently (EFFECT.md §8:
        //    Effect.all over Promise.all). On failure (e.g. initial-commit edge
        //    case), fall back to empty so the main response is not affected.
        const [stagedNumstat, unstagedNumstat, ignored] = yield* Effect.all(
          [
            runGit(["-c", "core.quotePath=false", "diff", "--cached", "--numstat", "--relative"], cwd).pipe(
              Effect.map(parseNumstat),
              Effect.orElseSucceed(
                () => new Map<string, { additions: number; deletions: number }>()
              )
            ),
            runGit(["-c", "core.quotePath=false", "diff", "--numstat", "--relative"], cwd).pipe(
              Effect.map(parseNumstat),
              Effect.orElseSucceed(
                () => new Map<string, { additions: number; deletions: number }>()
              )
            ),
            // ls-files, not `status --ignored`: paths come relative to cwd (what
            // the file tree is keyed by) and tracked files are never listed.
            runGit(
              ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
              cwd,
              IGNORED_MAX_BUFFER
            ).pipe(
              Effect.map(parseIgnored),
              Effect.orElseSucceed((): string[] => [])
            ),
          ],
          { concurrency: "unbounded" }
        ).pipe(Effect.withSpan("git.statusDetails"))

        for (const file of staged) {
          const stat = stagedNumstat.get(file.path)
          if (stat) {
            file.additions = stat.additions
            file.deletions = stat.deletions
          }
        }
        for (const file of unstaged) {
          const stat = unstagedNumstat.get(file.path)
          if (stat) {
            file.additions = stat.additions
            file.deletions = stat.deletions
          }
        }

        // 4. Untracked files never appear in `git diff --numstat`; count their
        //    lines so they show "+N -0" like every other row.
        const untracked = unstaged.filter((f) => f.status === "untracked")
        if (untracked.length > 0) {
          yield* Effect.forEach(
            untracked,
            (file) => {
              const abs = resolveInRepo(cwd, file.path)
              if (!abs) return Effect.void
              return countNewFileLines(abs).pipe(
                Effect.map((lines) => {
                  file.additions = lines
                  file.deletions = 0
                })
              )
            },
            { concurrency: 8, discard: true }
          ).pipe(Effect.withSpan("git.untrackedLines"))
        }

        yield* Effect.logDebug("git.status done").pipe(
          Effect.annotateLogs("staged.count", staged.length),
          Effect.annotateLogs("unstaged.count", unstaged.length)
        )

        return { staged, unstaged, ignored, cwd } satisfies GitStatusResponse
      }).pipe(Effect.withSpan("git.status", { attributes: { cwd } })),
  })
)
