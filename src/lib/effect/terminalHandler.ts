/**
 * handleTerminal — Effect-based WebSocket handler (the most complex handler).
 *
 *   - Scope.addFinalizer owns every listener cleanup; everything is released
 *     when the fiber is interrupted.
 *   - Stream.mapEffect replaces the imperative ws.on('message') dispatcher.
 *   - Heartbeat is driven by Schedule.spaced and cancels automatically.
 *   - Spawn / attach / signal / resize semantics match the original handler.
 */
import { execFileSync } from "child_process"
import { Effect, Scope, Schedule, Stream } from "effect"
import type { WebSocket } from "ws"
import { ValidationError, WSError } from "@cockpit/effect-core"
import { AGENT_STORE_ENV_KEYS } from "@cockpit/shared-utils"
import type { WSConnection } from "@cockpit/effect-services"
import { fromWebSocket } from "@cockpit/effect-runtime/server"
import {
  registerCommand,
  finalizeCommand,
  getRunningCommands,
  getRunningCommand,
  getRegistrySize,
  getAllProjectCwds,
  findSafeStart,
  writeStdinToCommand,
  spawnPtyInHost,
  spawnPipeInHost,
  adoptPtyHostSessions,
  interruptPidTree,
  retireRunningCommand,
  type PipeProcess,
  type PtyHandle,
} from "@cockpit/feature-console/server"
import {
  isWindows,
  getDefaultShell,
  getDefaultPath,
} from "@cockpit/shared-utils"
import { resolveGitBash, resolveWindowsPowerShell, resolveBashShell } from "../shell"

const HEARTBEAT = Schedule.spaced("30 seconds")

/**
 * PTY spawns in flight → the last size the page asked for meanwhile.
 *
 * Spawning is asynchronous (a round trip to the pty-host, or launching it), and
 * the page sends its first `resize` as soon as xterm has measured the bubble —
 * usually before the spawn has come back. With no registered command to apply
 * it to, that resize used to be dropped and the PTY stayed at the 120x30
 * default, so zsh laid its prompt out for a wider screen (right prompt wrapped,
 * stray `%` lines). Held here instead and applied once the PTY is registered.
 * Keyed by command id; a rerun's resize must reach the new PTY, not the old run
 * still registered under that id.
 */
const pendingPtySizes = new Map<string, { cols: number; rows: number } | null>()

/** Message of a spawn failure, unwrapping Effect's UnknownException. */
function errorMessage(e: unknown): string {
  const cause = (e as { error?: unknown }).error ?? e
  return cause instanceof Error ? cause.message : String(cause)
}
const OPEN_PREFERRED_SHELL_COMMAND = "__cockpit_open_preferred_shell__"

type PtySpawnTarget = {
  file: string
  args: string[]
  cwd: string
  name: string
}

function commandPath(command: string): string | null {
  try {
    // `command -v` is a shell builtin; the name travels as $1, never as code.
    const found = execFileSync("sh", ["-c", 'command -v "$1"', "sh", command], {
      encoding: "utf-8",
      timeout: 3000,
    })
      .trim()
      .split(/\r?\n/)[0]
    return found || null
  } catch {
    return null
  }
}

function loginShellArgs(shell: string): string[] {
  if (shell === "bash") return ["--login"]
  return ["-l"]
}

function resolvePreferredPtyShell(cwd: string): PtySpawnTarget {
  if (isWindows) {
    // Git Bash first, then PowerShell — the same order Claude Code applies on
    // Windows.
    //
    // Explicitly NOT wsl.exe, which is what this used to launch. Proxying the
    // terminal into WSL while the rest of Cockpit runs in the Windows namespace
    // gives one session two path vocabularies: the agent is told the project is
    // at `C:\Users\me\proj` while its own terminal sees `/mnt/c/Users/me/proj`,
    // so paths handed between them do not resolve. It also spawned with
    // `cwd: process.cwd()` rather than the project directory. Users who want a
    // Linux namespace should run all of Cockpit inside WSL, where it is an
    // ordinary Linux install and this branch never runs.
    const gitBash = resolveGitBash()
    if (gitBash) {
      return { file: gitBash, args: ["--login", "-i"], cwd, name: "bash" }
    }
    const pwsh = resolveWindowsPowerShell()
    const pwshName =
      pwsh.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || "powershell"
    return { file: pwsh, args: ["-NoLogo"], cwd, name: pwshName }
  }

  for (const shell of ["zsh", "bash", "sh"]) {
    const file = commandPath(shell)
    if (file) return { file, args: loginShellArgs(shell), cwd, name: shell }
  }

  const fallback = getDefaultShell()
  const fallbackName = fallback.split(/[\\/]/).pop() || fallback
  return {
    file: fallback,
    args: loginShellArgs(fallbackName),
    cwd,
    name: fallbackName,
  }
}

/**
 * Shell used to run a single command string with `["--login", "-c", cmd]`.
 *
 * On Windows this must be a bash — `getDefaultShell()` there resolves to
 * COMSPEC (cmd.exe), which treats `--login` as the command name and silently
 * does the wrong thing. Throws when no bash is installed; the caller's catch
 * turns it into a terminal error message. Call this lazily: opening a plain
 * shell goes through resolvePreferredPtyShell() and can fall back to
 * PowerShell, so it must not be blocked by a missing bash.
 */
export function resolveCommandShell(): string {
  if (!isWindows) return getDefaultShell()
  const bash = resolveBashShell()
  if (bash) return bash
  throw new Error(
    "bash not found — install Git Bash or WSL on Windows to run commands"
  )
}

/**
 * The environment every console command runs in, plus the caller's `env`.
 * Shared by the UI spawn (`exec` over /ws/terminal) and `cockpit terminal
 * open`, so a command started either way sees the same PATH / locale / data dir.
 */
export function buildChildEnv(env?: Record<string, string>): Record<string, string> {
  const childEnv: Record<string, string | undefined> = {
    // The server's own PATH — i.e. the one the user's interactive shell
    // exported when they launched cockpit. It must be set HERE, not only on
    // the pty branch: childEnv is rebuilt from scratch, and `zsh --login -c`
    // is NON-interactive, so it never sources ~/.zshrc. Without this, a pipe
    // command only sees the system PATH that /etc/zprofile's path_helper
    // builds, and every tool installed via an rc-file PATH edit (Android
    // platform-tools, ~/.local/bin, ~/.cargo/bin, nvm/pyenv shims) reports
    // `command not found` — while the exact same command works in a pty
    // bubble. Placed before ...env so a user-supplied PATH still wins.
    PATH: getDefaultPath(),
    HOME: process.env.HOME,
    USER: process.env.USER,
    SHELL: process.env.SHELL,
    TERM: "xterm-256color",
    // UTF-8 locale so the pty renders multi-byte text (CJK, emoji) correctly.
    // childEnv is rebuilt from scratch (not inherited from process.env), and a
    // macOS `--login` shell does NOT restore LANG (Terminal.app/iTerm inject it,
    // not the rc files) — so without this, vim/less open UTF-8 files in the
    // C/POSIX locale and mojibake every non-ASCII char. Pass the real locale
    // through when present, else fall back to a UTF-8 default; LC_ALL/LC_CTYPE
    // stay undefined (and are skipped below) unless the server actually has them.
    LANG: process.env.LANG ?? "en_US.UTF-8",
    LC_ALL: process.env.LC_ALL,
    LC_CTYPE: process.env.LC_CTYPE,
    FORCE_COLOR: "1",
    CLICOLOR: "1",
    CLICOLOR_FORCE: "1",
    PYTHONUNBUFFERED: "1",
    npm_config_color: "always",
    // Propagate the cockpit data dir + server port so CLI bridges
    // (cock-terminal/browser/connection) run inside the PTY resolve the
    // SAME data dir and hit THIS server, not a sibling dev/prod instance.
    // (childEnv is rebuilt from scratch, so these must be explicit.)
    COCKPIT_HOME: process.env.COCKPIT_HOME,
    COCKPIT_PORT: process.env.COCKPIT_PORT,
    // The shim that runs THIS server's CLI (bin/cli/shim.mjs). PATH above
    // already starts with its directory, but a login shell reorders PATH;
    // this survives that.
    COCKPIT_CLI: process.env.COCKPIT_CLI,
    // An agent CLI run here must open the store this server reads. Only what is
    // set: an explicit default path is not the same as unset to every CLI.
    ...Object.fromEntries(AGENT_STORE_ENV_KEYS.map((key) => [key, process.env[key] || undefined])),
    ...env,
  }

  // node-pty's env type rejects undefined values (child_process just skips
  // them), and JSON to the pty-host would drop them anyway — so drop the
  // unset keys here.
  const definedEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(childEnv)) {
    if (v !== undefined) definedEnv[k] = v
  }
  return definedEnv
}

// ─────────────────────────────────────────────────────────
// Per-connection cleanup registry
// ─────────────────────────────────────────────────────────

interface CleanupRegistry {
  /** Register a cleanup for the given commandId on the Scope; any previous cleanup runs first. */
  attach: (commandId: string, cleanup: () => void) => Effect.Effect<void>
  /**
   * Eagerly release the cleanup associated with a commandId. With `only`, release
   * it only while it is still that cleanup — a run's own exit must not tear down
   * the listeners a rerun has since attached under the same id.
   */
  detach: (commandId: string, only?: () => void) => Effect.Effect<void>
}

const makeCleanupRegistry = (): Effect.Effect<CleanupRegistry, never, Scope.Scope> =>
  Effect.gen(function* () {
    const map = new Map<string, () => void>()
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const f of map.values()) f()
        map.clear()
      })
    )
    return {
      attach: (commandId, cleanup) =>
        Effect.sync(() => {
          const old = map.get(commandId)
          if (old) old()
          map.set(commandId, cleanup)
        }),
      detach: (commandId, only) =>
        Effect.sync(() => {
          const old = map.get(commandId)
          if (old && (!only || old === only)) {
            old()
            map.delete(commandId)
          }
        }),
    }
  })

// ─────────────────────────────────────────────────────────
// listener attach — registers cleanups through the registry
// ─────────────────────────────────────────────────────────

const attachPipeListeners = (
  registry: CleanupRegistry,
  send: (msg: Record<string, unknown>) => Effect.Effect<void, WSError>,
  commandId: string,
  child: PipeProcess
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const onStdout = (data: Buffer | string) => {
      Effect.runFork(send({ type: "stdout", commandId, data: data.toString() }))
    }
    const onStderr = (data: Buffer | string) => {
      Effect.runFork(send({ type: "stderr", commandId, data: data.toString() }))
    }
    const pid = child.pid
    const cleanup = () => {
      child.stdout?.off("data", onStdout)
      child.stderr?.off("data", onStderr)
      child.off("close", onClose)
      child.off("error", onError)
    }
    const onClose = async (code: number | null) => {
      const exitCode = code ?? 0
      Effect.runFork(send({ type: "exit", commandId, code: exitCode }))
      try {
        await finalizeCommand(commandId, exitCode, pid)
      } catch (e) {
        Effect.runFork(
          Effect.logError("[ws/terminal] finalize error").pipe(
            Effect.annotateLogs("error", String(e))
          )
        )
      }
      Effect.runFork(registry.detach(commandId, cleanup))
    }
    const onError = async (error: Error) => {
      Effect.runFork(send({ type: "error", commandId, error: error.message }))
      try {
        await finalizeCommand(commandId, 1, pid)
      } catch {
        /* swallow */
      }
      Effect.runFork(registry.detach(commandId, cleanup))
    }

    child.stdout?.on("data", onStdout)
    child.stderr?.on("data", onStderr)
    child.on("close", onClose)
    child.on("error", onError)

    yield* registry.attach(commandId, cleanup)
  })

const attachPtyListeners = (
  registry: CleanupRegistry,
  send: (msg: Record<string, unknown>) => Effect.Effect<void, WSError>,
  commandId: string,
  pty: PtyHandle
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const dataDisposable = pty.onData((data: string) => {
      Effect.runFork(send({ type: "stdout", commandId, data }))
    })
    const ptyPid = pty.pid
    const cleanup = () => {
      dataDisposable.dispose()
      exitDisposable.dispose()
    }
    const exitDisposable = pty.onExit(async ({ exitCode }) => {
      Effect.runFork(send({ type: "exit", commandId, code: exitCode }))
      try {
        await finalizeCommand(commandId, exitCode, ptyPid)
      } catch (e) {
        Effect.runFork(
          Effect.logError("[ws/terminal] finalize error").pipe(
            Effect.annotateLogs("error", String(e))
          )
        )
      }
      Effect.runFork(registry.detach(commandId, cleanup))
    })

    yield* registry.attach(commandId, cleanup)
  })

// ─────────────────────────────────────────────────────────
// Message dispatcher (6 message types)
// ─────────────────────────────────────────────────────────

const dispatchMessage = (
  msg: Record<string, unknown>,
  projectCwd: string,
  registry: CleanupRegistry,
  send: (m: Record<string, unknown>) => Effect.Effect<void, WSError>
): Effect.Effect<void> =>
  Effect.sync(() => {
    const type = msg.type as string

    if (type === "exec") {
      const { commandId, command, cwd, tabId, env, usePty, cols, rows, sourceId } =
        msg as {
          commandId: string
          command: string
          cwd: string
          tabId: string
          env?: Record<string, string>
          usePty?: boolean
          cols?: number
          rows?: number
          sourceId?: string
        }

      if (!commandId || !command || !cwd || !tabId) {
        Effect.runFork(
          send({
            type: "error",
            commandId: commandId || "",
            error: "Missing required parameters",
          })
        )
        return
      }

      const definedEnv = buildChildEnv(env)

      // One process per commandId. A rerun of a command that is still running (double-
      // clicked rerun, or one that ignored the client's SIGINT) must retire the old
      // process first — otherwise it is orphaned: still running, unreachable from the UI.
      // Started before any spawn code below can run.
      // Stop forwarding the old run to THIS connection before retiring it: its exit
      // would otherwise reach the client after the rerun was already marked running,
      // flipping the bubble back to finished while the new process runs unseen.
      const retiring = getRunningCommand(commandId)
        ? (Effect.runSync(registry.detach(commandId)), retireRunningCommand(commandId))
        : null

      const spawnRun = () => {
        try {
          if (usePty) {
            const ptyTarget =
              command === OPEN_PREFERRED_SHELL_COMMAND
                ? resolvePreferredPtyShell(cwd)
                : { file: resolveCommandShell(), args: ["--login", "-c", command], cwd, name: command }
            // The PTY lives in the pty-host process, not here, so it survives a
            // cockpit update/restart. `meta` is what the next server needs to
            // re-register it (see adoptPtySessions in RunningCommandRegistry).
            const timestamp = new Date().toISOString()
            const meta = {
              commandId,
              command: ptyTarget.name,
              cwd,
              projectCwd,
              tabId,
              timestamp,
              ...(sourceId ? { sourceId } : {}),
            }
            pendingPtySizes.set(commandId, null)
            Effect.runFork(
              Effect.tryPromise(() =>
                spawnPtyInHost({
                  id: commandId,
                  file: ptyTarget.file,
                  args: ptyTarget.args,
                  cwd: ptyTarget.cwd,
                  env: definedEnv,
                  cols: cols || 120,
                  rows: rows || 30,
                  meta,
                })
              ).pipe(
                Effect.flatMap((ptyProcess) =>
                  Effect.sync(() => {
                    const size = pendingPtySizes.get(commandId)
                    registerCommand({
                      ...meta,
                      pid: ptyProcess.pid,
                      ptyProcess,
                      usePty: true,
                      ptySize: size ?? { cols: cols || 120, rows: rows || 30 },
                    })
                    if (size) ptyProcess.resize(size.cols, size.rows)
                    Effect.runFork(send({ type: "pid", commandId, pid: ptyProcess.pid, command: ptyTarget.name }))
                    Effect.runFork(
                      attachPtyListeners(registry, send, commandId, ptyProcess)
                    )
                  })
                ),
                Effect.catchAll((e) =>
                  send({ type: "error", commandId, error: errorMessage(e) }).pipe(
                    Effect.catchAll(() => Effect.void)
                  )
                ),
                Effect.ensuring(Effect.sync(() => pendingPtySizes.delete(commandId)))
              )
            )
          } else {
            const shell = resolveCommandShell()
            const meta = {
              commandId,
              command,
              cwd,
              projectCwd,
              tabId,
              timestamp: new Date().toISOString(),
              ...(sourceId ? { sourceId } : {}),
            }
            const register = (child: PipeProcess) => {
              if (!child.pid) {
                Effect.runFork(
                  send({ type: "error", commandId, error: "Failed to spawn process" })
                )
                return
              }
              registerCommand({
                commandId,
                command,
                cwd,
                projectCwd,
                tabId,
                pid: child.pid,
                process: child,
                timestamp: meta.timestamp,
                sourceId,
              })
              Effect.runFork(send({ type: "pid", commandId, pid: child.pid, command }))
              Effect.runFork(
                attachPipeListeners(registry, send, commandId, child)
              )
            }
            // Like PTYs, pipe commands run in the pty-host so they survive a
            // cockpit update/restart.
            Effect.runFork(
              Effect.tryPromise(() =>
                spawnPipeInHost({
                  id: commandId,
                  file: shell,
                  args: ["--login", "-c", command],
                  cwd,
                  env: definedEnv,
                  meta,
                })
              ).pipe(
                Effect.flatMap((child) => Effect.sync(() => register(child))),
                Effect.catchAll((e) =>
                  send({ type: "error", commandId, error: errorMessage(e) }).pipe(
                    Effect.catchAll(() => Effect.void)
                  )
                )
              )
            )
          }
        } catch (e) {
          Effect.runFork(
            send({ type: "error", commandId, error: (e as Error).message })
          )
        }
      }

      if (!retiring) {
        spawnRun()
      } else {
        Effect.runFork(
          Effect.promise(() => retiring).pipe(
            Effect.flatMap((free) =>
              free
                ? Effect.sync(spawnRun)
                : send({ type: "error", commandId, error: "previous run of this command is still exiting" }).pipe(
                    Effect.catchAll(() => Effect.void)
                  )
            )
          )
        )
      }
    } else if (type === "stdin") {
      const { commandId, data } = msg as { commandId: string; data: string }
      const cmd = getRunningCommand(commandId)
      if (!cmd) return
      // Pipe-mode control-char → signal decoding lives in writeStdinToCommand
      // so the HTTP /api/terminal/stdin path can share the same semantics.
      writeStdinToCommand(cmd, data)
    } else if (type === "attach") {
      const { commandId } = msg as { commandId: string }
      const cmd = getRunningCommand(commandId)
      if (!cmd) {
        Effect.runFork(
          send({
            type: "error",
            commandId,
            error: "Command not found or already finished",
          })
        )
        return
      }
      // `cols`/`rows`: the PTY's current size, for read-only viewers that must
      // render at it (TerminalPreview). The Console bubble ignores them — it
      // sizes the PTY itself.
      Effect.runFork(
        send({
          type: "pid",
          commandId,
          pid: cmd.pid,
          command: cmd.command,
          ...(cmd.usePty && cmd.ptySize ? cmd.ptySize : {}),
        })
      )

      if (cmd.usePty && cmd.ptyRingBuffer) {
        const snap = cmd.ptyRingBuffer.snapshot()
        if (snap) {
          const replay = snap.slice(findSafeStart(snap))
          if (replay)
            Effect.runFork(send({ type: "stdout", commandId, data: replay }))
        }
      } else {
        const buffered =
          cmd.outputLines.join("\n") +
          (cmd.outputPartial ? "\n" + cmd.outputPartial : "")
        if (buffered) {
          Effect.runFork(send({ type: "stdout", commandId, data: buffered }))
        }
      }

      if (cmd.usePty && cmd.ptyProcess) {
        Effect.runFork(
          attachPtyListeners(registry, send, commandId, cmd.ptyProcess)
        )
      } else if (cmd.process) {
        Effect.runFork(
          attachPipeListeners(registry, send, commandId, cmd.process)
        )
      }
    } else if (type === "interrupt") {
      const { pid } = msg as { pid: number }
      interruptPidTree(pid)
    } else if (type === "resize") {
      const { commandId, cols, rows } = msg as {
        commandId: string
        cols: number
        rows: number
      }
      if (pendingPtySizes.has(commandId)) {
        pendingPtySizes.set(commandId, { cols, rows })
      }
      const cmd = getRunningCommand(commandId)
      if (cmd?.usePty && cmd.ptyProcess) {
        try {
          cmd.ptyProcess.resize(cols, rows)
          cmd.ptySize = { cols, rows }
        } catch {
          /* exited */
        }
      }
    } else if (type === "running") {
      // After a restart the answer must include PTYs adopted from the
      // pty-host, or the page would not re-attach to them.
      Effect.runFork(
        Effect.promise(adoptPtyHostSessions).pipe(
          Effect.andThen(() => {
            const commands = getRunningCommands(projectCwd)
            if (commands.length === 0) {
              const size = getRegistrySize()
              const cwds = getAllProjectCwds()
              Effect.runFork(
                Effect.logWarning("[ws/terminal] running query: 0 commands").pipe(
                  Effect.annotateLogs("projectCwd", projectCwd),
                  Effect.annotateLogs("registryTotal", size),
                  Effect.annotateLogs("cwds", cwds)
                )
              )
            }
            return send({ type: "running", commands })
          }),
          Effect.catchAll(() => Effect.void)
        )
      )
    }
  })

// ─────────────────────────────────────────────────────────
// Main entry
// ─────────────────────────────────────────────────────────

export const handleTerminal = (
  conn: WSConnection,
  projectCwd: string
): Effect.Effect<void, WSError | ValidationError, Scope.Scope> =>
  Effect.gen(function* () {
    if (!projectCwd) {
      return yield* Effect.fail(
        new ValidationError({ field: "projectCwd", reason: "missing" })
      )
    }

    yield* Effect.logInfo("ws/terminal start").pipe(
      Effect.annotateLogs("projectCwd", projectCwd)
    )

    const registry = yield* makeCleanupRegistry()

    // Heartbeat
    yield* Effect.forkScoped(
      Effect.repeat(conn.send({ type: "ping" }), HEARTBEAT)
    )

    // Main message loop
    yield* conn.messages.pipe(
      Stream.mapEffect((raw) =>
        dispatchMessage(
          raw as Record<string, unknown>,
          projectCwd,
          registry,
          conn.send
        )
      ),
      Stream.runDrain
    )
  }).pipe(
    Effect.withSpan("ws.handleTerminal", { attributes: { projectCwd } })
  )

// Bridge
export const runTerminalHandler = (ws: WebSocket, projectCwd: string): void => {
  const program = Effect.scoped(
    Effect.gen(function* () {
      const conn = yield* fromWebSocket(ws, "terminal")
      yield* handleTerminal(conn, projectCwd)
    })
  ).pipe(
    Effect.catchTag("ValidationError", (e) =>
      Effect.sync(() => ws.close(4400, e.reason))
    ),
    Effect.catchAll((e) =>
      Effect.logError("[ws/terminal]").pipe(
        Effect.annotateLogs("error", JSON.stringify(e))
      )
    )
  )
  const fiber = Effect.runFork(program)
  ws.on("close", () => {
    Effect.runFork(fiber.interruptAsFork(fiber.id()))
  })
}
