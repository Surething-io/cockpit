/**
 * /api/lsp/hover — P8+ migration
 *
 * Never starts a language server: moving the mouse over code must not load a
 * whole project into memory (several GB for a large one). Only an explicit
 * action — go to definition, find references — does. Until one is ready the
 * answer is the bare identifier.
 */
import { readFile } from "fs/promises"
import { resolve } from "path"
import { Effect } from "effect"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { AppError, ValidationError } from "@cockpit/effect-core"
import { getLanguageForFile } from "../../../common/lspLanguage"
import type { HoverResponse } from "../../../contract/lsp"
import {
  getWarmServer,
  ensureFileOpen,
} from "@cockpit/feature-explorer/server/lsp/LSPServerRegistry"
import { identifierAt } from "../../lsp/identifierAt"

interface LspBody {
  cwd?: string
  filePath?: string
  line?: number
  column?: number
}

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as LspBody
    if (!body.filePath || !body.line || !body.column) {
      return yield* Effect.fail(
        new ValidationError({
          field: !body.filePath
            ? "filePath"
            : !body.line
              ? "line"
              : "column",
          reason: "missing",
        })
      )
    }
    const { cwd, filePath, line, column } = body

    const language = getLanguageForFile(filePath)
    if (!language) return ok({ hover: null } satisfies HoverResponse)

    const projectCwd = cwd || process.cwd()
    const absPath = resolve(projectCwd, filePath)
    const content = yield* Effect.tryPromise({
      try: () => readFile(absPath, "utf-8"),
      catch: (cause) =>
        new ValidationError({
          field: "filePath",
          reason: `cannot read file: ${String(cause)}`,
        }),
    })

    const server = getWarmServer(language, projectCwd)
    if (!server) {
      const symbol = yield* Effect.tryPromise({
        try: () => identifierAt(absPath, content, line, column),
        catch: (cause) =>
          new AppError({ message: "identifier lookup failed", cause }),
      })
      return ok({ hover: null, symbol } satisfies HoverResponse)
    }

    const hover = yield* Effect.tryPromise({
      try: async () => {
        await ensureFileOpen(server, absPath, content)
        return server.adapter.hover(absPath, line, column)
      },
      catch: (cause) =>
        new AppError({ message: "LSP hover failed", cause }),
    })

    return ok({ hover } satisfies HoverResponse)
  })
)
