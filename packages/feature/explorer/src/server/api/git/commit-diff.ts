/**
 * /api/git/commit-diff
 *
 * Fetch the diff for a commit:
 * - without `file`: returns the list of changed files
 * - with `file`:    returns oldContent / newContent for that single file
 *
 * Merge commits and regular commits use different diff commands.
 */
import { execFile } from "child_process"
import { promisify } from "util"
import { Effect } from "effect"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { AppError, ValidationError } from "@cockpit/effect-core"
import { isImagePath } from "@cockpit/feature-explorer/server/files/shared"
import {
  fromRepoPath,
  parsePrefix,
  revPath,
  SHOW_PREFIX_ARGS,
} from "@cockpit/feature-explorer/server/effect/gitPaths"

const execFileAsync = promisify(execFile)

/** A full or abbreviated object name — never something git could read as an option. */
const COMMIT_HASH = /^[0-9a-f]{4,64}$/i

function unquotePath(p: string): string {
  if (p.startsWith('"') && p.endsWith('"')) return p.slice(1, -1)
  return p
}

interface FileChange {
  path: string
  status: "added" | "modified" | "deleted" | "renamed"
  oldPath?: string
  additions: number
  deletions: number
}

const runGit = (
  args: string[],
  cwd: string,
  maxBuffer = 10 * 1024 * 1024
): Effect.Effect<string, AppError> =>
  Effect.tryPromise({
    try: () =>
      execFileAsync("git", args, { cwd, maxBuffer }).then((r) => r.stdout),
    catch: (cause) =>
      new AppError({ message: `git command failed: git ${args.join(" ")}`, cause }),
  })

const runGitOrEmpty = (
  args: string[],
  cwd: string
): Effect.Effect<string> =>
  runGit(args, cwd).pipe(Effect.orElseSucceed(() => ""))

/** Does `<rev>:<file>` resolve to a blob? Costs no content transfer. */
const blobExists = (
  cwd: string,
  rev: string,
  file: string
): Effect.Effect<boolean> =>
  runGit(["cat-file", "-e", revPath(rev, file)], cwd).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  )

const getChangedFiles = (cwd: string, hash: string) =>
  Effect.gen(function* () {
    const parentInfo = yield* runGit(
      ["rev-list", "--parents", "-n", "1", hash],
      cwd
    )
    const parents = parentInfo.trim().split(" ").slice(1)
    const isMergeCommit = parents.length > 1

    const q = ["-c", "core.quotePath=false"]
    const [nameStatusCmd, numstatCmd] = isMergeCommit
      ? [
          [...q, "diff", `${hash}^1`, hash, "--name-status"],
          [...q, "diff", `${hash}^1`, hash, "--numstat"],
        ]
      : [
          [...q, "show", hash, "--name-status", "--format="],
          [...q, "show", hash, "--numstat", "--format="],
        ]

    const [nameStatus, numstat, prefix] = yield* Effect.all(
      [
        runGit(nameStatusCmd, cwd),
        runGit(numstatCmd, cwd),
        runGit(SHOW_PREFIX_ARGS, cwd).pipe(Effect.map(parsePrefix)),
      ],
      { concurrency: "unbounded" }
    )

    const statsMap = new Map<
      string,
      { additions: number; deletions: number }
    >()
    numstat
      .split("\n")
      .filter(Boolean)
      .forEach((line) => {
        const parts = line.split("\t")
        if (parts.length >= 3) {
          const additions = parts[0] === "-" ? 0 : parseInt(parts[0], 10)
          const deletions = parts[1] === "-" ? 0 : parseInt(parts[1], 10)
          let filename = parts.slice(2).join("\t")
          filename = unquotePath(filename)
          statsMap.set(filename, { additions, deletions })
        }
      })

    const files: FileChange[] = []
    nameStatus
      .split("\n")
      .filter(Boolean)
      .forEach((line) => {
        const parts = line.split("\t")
        if (parts.length < 2) return

        const statusCode = parts[0]
        let status: FileChange["status"]
        let path: string
        let oldPath: string | undefined

        if (statusCode.startsWith("R")) {
          status = "renamed"
          oldPath = unquotePath(parts[1])
          path = unquotePath(parts[2])
        } else {
          path = unquotePath(parts[1])
          switch (statusCode) {
            case "A":
              status = "added"
              break
            case "D":
              status = "deleted"
              break
            case "M":
            default:
              status = "modified"
              break
          }
        }

        const stats = statsMap.get(path) ||
          statsMap.get(oldPath || "") || { additions: 0, deletions: 0 }

        files.push({
          path: fromRepoPath(prefix, path),
          status,
          oldPath: oldPath && fromRepoPath(prefix, oldPath),
          additions: stats.additions,
          deletions: stats.deletions,
        })
      })

    return ok({ files })
  })

const getFileDiff = (cwd: string, hash: string, file: string) =>
  Effect.gen(function* () {
    const parentHash = (yield* runGitOrEmpty(
      ["rev-parse", `${hash}^1`],
      cwd
    )).trim()

    // Images never travel as content. `git show` on a PNG read with the
    // utf-8 default yields mojibake, which the text differ then happily renders
    // line by line — that garbage is exactly what the history panel used to
    // show. All the client needs is which revisions hold the blob; it renders
    // an <img> against /api/git/blob for each side.
    if (isImagePath(file)) {
      const [inOld, inNew] = yield* Effect.all(
        [
          parentHash ? blobExists(cwd, parentHash, file) : Effect.succeed(false),
          blobExists(cwd, hash, file),
        ],
        { concurrency: "unbounded" }
      )
      return ok({
        oldContent: "",
        newContent: "",
        filePath: file,
        isNew: !inOld && inNew,
        isDeleted: inOld && !inNew,
        isImage: true,
        oldRev: inOld ? parentHash : null,
        newRev: inNew ? hash : null,
      })
    }

    const oldContent = parentHash
      ? yield* runGitOrEmpty(["show", revPath(parentHash, file)], cwd)
      : ""

    const newContent = yield* runGitOrEmpty(["show", revPath(hash, file)], cwd)

    const isNew = oldContent === "" && newContent !== ""
    const isDeleted = oldContent !== "" && newContent === ""

    return ok({
      oldContent,
      newContent,
      filePath: file,
      isNew,
      isDeleted,
    })
  })

export const GET = handler((req) =>
  Effect.gen(function* () {
    const sp = new URL(req.url).searchParams
    const cwd = sp.get("cwd") || process.cwd()
    const hash = sp.get("hash")
    const file = sp.get("file")

    if (!hash) {
      return yield* Effect.fail(
        new ValidationError({ field: "hash", reason: "missing" })
      )
    }
    if (!COMMIT_HASH.test(hash)) {
      return yield* Effect.fail(
        new ValidationError({ field: "hash", reason: "not a commit hash" })
      )
    }

    if (file) return yield* getFileDiff(cwd, hash, file)
    return yield* getChangedFiles(cwd, hash)
  }).pipe(Effect.withSpan("api.git.commit-diff"))
)
