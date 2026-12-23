/**
 * /api/comments — P8+ migration
 *
 * Code-comment CRUD (GET/POST/PUT/DELETE).
 */
import { Effect } from "effect"
import {
  getCommentsFilePath,
  readJsonFile,
  writeJsonFile,
  withFileLock,
} from "@cockpit/shared-utils"
import { readFileWithin } from "@cockpit/shared-utils/dirFiles"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { buildFileLink, buildProjectLink } from "@cockpit/shared-utils/sessionLink"
import { CHAT_COMMENT_FILE } from "../../shared/aiMessage"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import {
  FSError,
  NotFoundError,
  ValidationError,
} from "@cockpit/effect-core"

export interface CodeComment {
  id: string
  filePath: string
  startLine: number
  endLine: number
  content: string
  selectedText?: string
  /** The agent that wrote it with `cockpit comment add`; absent on the user's own. */
  author?: string
  createdAt: number
  updatedAt?: number
}

interface CommentsData {
  comments: CodeComment[]
}

const readComments = (
  cwd: string
): Effect.Effect<CommentsData, FSError> =>
  Effect.tryPromise({
    try: () =>
      readJsonFile<CommentsData>(getCommentsFilePath(cwd), {
        comments: [],
      }),
    catch: (cause) =>
      new FSError({ path: getCommentsFilePath(cwd), op: "read", cause }),
  })

/** Who wrote it, when a `cockpit` command did (the CLI names its caller; the UI sends none). */
const agentAuthor = (req: Request): string | undefined => {
  const caller = req.headers.get("x-cockpit-caller")?.trim()
  if (!caller) return undefined
  return caller.startsWith("run:") ? "agent" : caller.slice(0, 40)
}

/** Where the comment is seen: its file, or the project for one on a chat reply. */
const linkOf = (cwd: string, c: CodeComment): string =>
  c.filePath === CHAT_COMMENT_FILE ? buildProjectLink(cwd) : buildFileLink(cwd, c.filePath)

/**
 * The text of the lines a comment is put on, for a caller that names them instead of
 * selecting them (`fromFile`). The file and the range must exist: a comment on lines that
 * are not there would show up nowhere.
 */
const linesOfFile = (cwd: string, filePath: string, startLine: number, endLine: number) =>
  Effect.gen(function* () {
    const read = yield* Effect.tryPromise({
      try: () => readFileWithin(cwd, filePath),
      catch: (cause) => new FSError({ path: filePath, op: "read", cause }),
    })
    const invalid = (reason: string) => Effect.fail(new ValidationError({ field: "filePath", reason }))
    if (read.kind === "missing") return yield* invalid(`no such file in ${cwd}: ${filePath}`)
    if (read.kind === "outside") return yield* invalid(`${filePath} is outside the project ${cwd}`)
    if (read.kind !== "text") return yield* invalid(`${filePath} is not a text file that can be commented on`)
    const lines = read.content.replace(/\r?\n$/, "").split(/\r?\n/)
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine || endLine > lines.length) {
      return yield* Effect.fail(new ValidationError({
        field: "startLine|endLine",
        reason: `${filePath} has lines 1-${lines.length}, not ${startLine}-${endLine}`,
      }))
    }
    return lines.slice(startLine - 1, endLine).join("\n")
  })

export const GET = handler((req) =>
  Effect.gen(function* () {
    const sp = new URL(req.url).searchParams
    const cwd = sp.get("cwd")
    const filePath = sp.get("filePath")
    if (!cwd) {
      return yield* Effect.fail(
        new ValidationError({ field: "cwd", reason: "missing" })
      )
    }
    const data = yield* readComments(cwd)
    if (filePath) {
      return ok({
        comments: data.comments.filter((c) => c.filePath === filePath),
      })
    }
    return ok(data)
  })
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as {
      cwd?: string
      filePath?: string
      startLine?: number
      endLine?: number
      content?: string
      selectedText?: string
      /** Take the text from the file, and require the lines to exist. */
      fromFile?: boolean
    }
    if (
      !body.cwd ||
      !body.filePath ||
      body.startLine === undefined ||
      body.endLine === undefined ||
      body.content === undefined
    ) {
      return yield* Effect.fail(
        new ValidationError({
          field: "cwd|filePath|startLine|endLine|content",
          reason: "missing",
        })
      )
    }
    const { cwd, filePath, startLine, endLine, content } = body
    const selectedText = body.fromFile === true
      ? yield* linesOfFile(cwd, filePath, startLine, endLine)
      : body.selectedText
    const author = agentAuthor(req)
    const path = getCommentsFilePath(cwd)
    const newComment: CodeComment = {
      id: `comment-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      filePath,
      startLine,
      endLine,
      content,
      ...(selectedText ? { selectedText } : {}),
      ...(author ? { author } : {}),
      createdAt: Date.now(),
    }
    // Locked read-modify-write so concurrent comment adds/deletes don't clobber each other.
    yield* Effect.tryPromise({
      try: () =>
        withFileLock(path, async () => {
          const data = await readJsonFile<CommentsData>(path, { comments: [] })
          data.comments.push(newComment)
          await writeJsonFile(path, data)
        }),
      catch: (cause) => new FSError({ path, op: "write", cause }),
    })
    yield* Effect.sync(() => announceResource("comments"))
    return ok({ comment: newComment, link: linkOf(cwd, newComment) })
  })
)

export const PUT = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as {
      cwd?: string
      id?: string
      content?: string
    }
    if (!body.cwd || !body.id || body.content === undefined) {
      return yield* Effect.fail(
        new ValidationError({
          field: "cwd|id|content",
          reason: "missing",
        })
      )
    }
    const { cwd, id, content } = body
    const path = getCommentsFilePath(cwd)
    const updated = yield* Effect.tryPromise({
      try: () =>
        withFileLock(path, async () => {
          const data = await readJsonFile<CommentsData>(path, { comments: [] })
          const idx = data.comments.findIndex((c) => c.id === id)
          if (idx === -1) return null
          const previous = data.comments[idx].content
          data.comments[idx] = {
            ...data.comments[idx],
            content,
            updatedAt: Date.now(),
          }
          await writeJsonFile(path, data)
          return { comment: data.comments[idx], previous }
        }),
      catch: (cause) => new FSError({ path, op: "write", cause }),
    })
    if (!updated) {
      return yield* Effect.fail(new NotFoundError({ resource: "comment", id }))
    }
    yield* Effect.sync(() => announceResource("comments"))
    // `previous`: what an edit replaced, so it can be put back.
    return ok({ ...updated, link: linkOf(cwd, updated.comment) })
  })
)

export const DELETE = handler((req) =>
  Effect.gen(function* () {
    const sp = new URL(req.url).searchParams
    const cwd = sp.get("cwd")
    const id = sp.get("id")
    const all = sp.get("all")
    if (!cwd) {
      return yield* Effect.fail(
        new ValidationError({ field: "cwd", reason: "missing" })
      )
    }
    const path = getCommentsFilePath(cwd)
    if (all === "true") {
      yield* Effect.tryPromise({
        try: () => withFileLock(path, () => writeJsonFile(path, { comments: [] })),
        catch: (cause) => new FSError({ path, op: "write", cause }),
      })
      yield* Effect.sync(() => announceResource("comments"))
      return ok({ success: true })
    }
    if (!id) {
      return yield* Effect.fail(
        new ValidationError({ field: "id", reason: "missing" })
      )
    }
    const removed = yield* Effect.tryPromise({
      try: () =>
        withFileLock(path, async () => {
          const data = await readJsonFile<CommentsData>(path, { comments: [] })
          const idx = data.comments.findIndex((c) => c.id === id)
          if (idx === -1) return null
          const [gone] = data.comments.splice(idx, 1)
          await writeJsonFile(path, data)
          return gone
        }),
      catch: (cause) => new FSError({ path, op: "write", cause }),
    })
    if (!removed) {
      return yield* Effect.fail(new NotFoundError({ resource: "comment", id }))
    }
    yield* Effect.sync(() => announceResource("comments"))
    return ok({ success: true, comment: removed, link: linkOf(cwd, removed) })
  })
)
