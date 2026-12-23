/** Stored comments, for server code beyond the /api/comments route (`cockpit comment send`). */
import { isDeepStrictEqual } from "util"
import { join } from "node:path"
import { Effect } from "effect"
import { getCommentsFilePath, readJsonFile, withFileLock, writeJsonFile } from "@cockpit/shared-utils"
import { readFileWithin } from "@cockpit/shared-utils/dirFiles"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { FSError, ValidationError } from "@cockpit/effect-core"
import { CHAT_COMMENT_FILE, ENGLISH_WORDS, formatAIMessage, type CodeReference } from "../../shared/aiMessage"
import type { CodeComment } from "../api/comments"

interface CommentsFile {
  comments: CodeComment[]
}

export const readComments = (cwd: string): Effect.Effect<CodeComment[], FSError> => {
  const path = getCommentsFilePath(cwd)
  return Effect.tryPromise({
    try: () => readJsonFile<CommentsFile>(path, { comments: [] }),
    catch: (cause) => new FSError({ path, op: "read", cause }),
  }).pipe(Effect.map((data) => data.comments))
}

/**
 * Delete these comments as they were read: one edited since is not the one the caller acted
 * on, and stays, like one added since. Returns how many went.
 */
export const removeComments = (cwd: string, read: ReadonlyArray<CodeComment>): Effect.Effect<number, FSError> => {
  const path = getCommentsFilePath(cwd)
  return Effect.tryPromise({
    try: () =>
      withFileLock(path, async () => {
        const { comments } = await readJsonFile<CommentsFile>(path, { comments: [] })
        const kept = comments.filter((c) => !read.some((r) => isDeepStrictEqual(r, c)))
        if (kept.length < comments.length) await writeJsonFile(path, { comments: kept })
        return comments.length - kept.length
      }),
    catch: (cause) => new FSError({ path, op: "write", cause }),
  }).pipe(Effect.tap((gone) => Effect.sync(() => { if (gone) announceResource("comments") })))
}

/** The code a comment is on: what was selected, else (older records) its lines in the file now. */
const codeOf = (cwd: string, c: CodeComment): Effect.Effect<string, string> => {
  if (c.selectedText) return Effect.succeed(c.selectedText)
  // A quoted chat message, or a selection in a rendered page: nothing to read it back from.
  if (c.filePath === CHAT_COMMENT_FILE || c.endLine < 1) return Effect.fail("the text it was on was not kept")
  return Effect.tryPromise({
    try: () => readFileWithin(cwd, c.filePath),
    catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
  }).pipe(Effect.flatMap((read) => {
    if (read.kind !== "text") return Effect.fail(NO_CODE[read.kind])
    const lines = read.content.split("\n")
    return c.endLine <= lines.length
      ? Effect.succeed(lines.slice(Math.max(0, c.startLine - 1), c.endLine).join("\n"))
      : Effect.fail(`the file has only ${lines.length} lines now`)
  }))
}

const NO_CODE = {
  missing: "the file is gone",
  outside: "the file is outside the project",
  binary: "the file is binary",
  tooLarge: "the file is too large",
} as const

/**
 * The comments as one message to a model. `absolutePaths` when its reader works in another
 * project, where a path relative to this one names nothing — or the wrong file.
 *
 * All or nothing: a comment whose code cannot be had fails the whole message and is named,
 * so whoever sends it never takes a comment without its code for one that was delivered.
 */
export const commentsMessage = (
  cwd: string,
  comments: ReadonlyArray<CodeComment>,
  opts: { question: string; absolutePaths: boolean },
): Effect.Effect<string, ValidationError> =>
  Effect.validateAll(comments, (c) => codeOf(cwd, c).pipe(
    Effect.map((codeContent): CodeReference => ({
      filePath: opts.absolutePaths && c.filePath !== CHAT_COMMENT_FILE ? join(cwd, c.filePath) : c.filePath,
      startLine: c.startLine,
      endLine: c.endLine,
      codeContent,
      ...(c.content ? { note: c.content } : {}),
    })),
    Effect.mapError((why) => `${c.id} (${c.filePath}:${c.startLine}): ${why}`),
  )).pipe(
    Effect.mapError((problems) => new ValidationError({
      field: "comments",
      reason: `nothing was sent, no code for ${[...problems].join("; ")}. Name the other comments by id, or remove these`,
    })),
    Effect.map((references) => formatAIMessage(references, opts.question, ENGLISH_WORDS)),
  )
