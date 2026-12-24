/**
 * /api/git/head
 *
 * What is checked out in `cwd`: the branch name, or the short commit hash when
 * detached. Separate from /api/git/branches because the phone header asks on
 * every chat open and needs one name, not the whole branch list.
 *
 * `head: null` (not an error) when there is no repository: a chat may run in
 * any directory.
 */
import { execFile } from "child_process"
import { promisify } from "util"
import { Effect } from "effect"
import { handler, ok } from "@cockpit/effect-runtime/server"

const execFileAsync = promisify(execFile)

const runGitOrNull = (
  args: string[],
  cwd: string
): Effect.Effect<string | null> =>
  Effect.tryPromise(() => execFileAsync("git", args, { cwd })).pipe(
    Effect.map((r) => r.stdout.trim() || null),
    Effect.orElseSucceed(() => null)
  )

export const GET = handler((req) =>
  Effect.gen(function* () {
    const cwd = new URL(req.url).searchParams.get("cwd") || process.cwd()
    // symbolic-ref also names the branch of a repository with no commits yet.
    const branch = yield* runGitOrNull(["symbolic-ref", "--short", "-q", "HEAD"], cwd)
    if (branch) return ok({ head: branch, detached: false })
    const hash = yield* runGitOrNull(["rev-parse", "--short", "HEAD"], cwd)
    return ok({ head: hash, detached: hash !== null })
  }).pipe(Effect.withSpan("api.git.head"))
)
