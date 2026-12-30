/**
 * /api/bash — P8+ migration
 *
 * Chat's ! prefix command; lightweight bash execution (does not go through the terminal WS).
 */
import { exec, execFile, type ExecFileException } from "child_process"
import { Effect } from "effect"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { ValidationError } from "@cockpit/effect-core"
import { isWindows, sanitizedSpawnEnv } from "@cockpit/shared-utils"
import { commandLaunch } from "@cockpit/shared-utils/commandShell"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as {
      command?: unknown
      cwd?: string
    }
    if (!body.command || typeof body.command !== "string") {
      return yield* Effect.fail(
        new ValidationError({ field: "command", reason: "missing" })
      )
    }
    const { command, cwd } = body

    const result = yield* Effect.promise(
      () =>
        new Promise<{
          stdout: string
          stderr: string
          exitCode: number
        }>((resolve) => {
          const options = {
            cwd: cwd || process.cwd(),
            timeout: 30000,
            maxBuffer: 1024 * 1024,
            env: sanitizedSpawnEnv({ FORCE_COLOR: "0" }),
          }
          const done = (error: Pick<ExecFileException, "code"> | null, stdout: string, stderr: string) => {
            resolve({
              stdout: stdout || "",
              stderr: stderr || "",
              exitCode: typeof error?.code === "number" ? error.code : error ? 1 : 0,
            })
          }
          if (!isWindows) {
            exec(command, options, done)
            return
          }
          try {
            // Not exec: it would run cmd.exe, whose output is not UTF-8.
            const { file, args } = commandLaunch(command)
            execFile(file, args, { ...options, windowsHide: true }, done)
          } catch (error) {
            resolve({ stdout: "", stderr: error instanceof Error ? error.message : String(error), exitCode: 1 })
          }
        })
    )

    return ok({ ok: true, ...result })
  })
)
