/**
 * Server-only shell helpers for the cockpit.bash channel.
 *
 * These live here (not in @cockpit/shared-utils/platform.ts) on purpose:
 * platform.ts is isomorphic (the browser bundle imports modKey from it), so it
 * must not import node `fs`/`child_process`. This module is only imported from
 * server code (src/lib/effect/*), so it can.
 */
import { accessSync, constants, statSync } from "fs"
import { userInfo } from "os"
import { basename, delimiter, isAbsolute, join } from "path"
import { spawn, type ChildProcess } from "child_process"
import { isWindows, getDefaultPath, sanitizedSpawnEnv } from "@cockpit/shared-utils"

export { resolveBashShell } from "@cockpit/shared-utils/commandShell"

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The shell on the user's account record; null when the uid has no record. */
function accountShell(): string | null {
  try {
    return userInfo().shell
  } catch {
    return null
  }
}

/** Shells that end the session at once; service accounts are often given one. */
const NO_LOGIN = new Set(["nologin", "false", "true"])

/**
 * The shell a new interactive terminal opens on macOS / Linux: the user's own,
 * as their system terminal does — `$SHELL`, then the account's login shell —
 * so prompt, aliases and PATH match. zsh, bash and sh are only fallbacks, so a
 * stale `$SHELL` or a no-login account still gets a working terminal.
 */
export function resolveInteractiveShell({
  shell = process.env.SHELL,
  account = accountShell,
  path = getDefaultPath(),
}: { shell?: string; account?: () => string | null; path?: string } = {}): string {
  const usable = (file: string | null | undefined): file is string =>
    !!file && isAbsolute(file) && !NO_LOGIN.has(basename(file)) && isExecutableFile(file)

  if (usable(shell)) return shell
  const login = account()
  if (usable(login)) return login
  for (const name of ["zsh", "bash", "sh"]) {
    for (const dir of path.split(delimiter)) {
      const file = join(dir, name)
      if (usable(file)) return file
    }
  }
  return "/bin/sh"
}

/**
 * `overrides` on top of the server's own environment, for Windows terminals.
 *
 * macOS and Linux start from a short list because a login shell fills in the
 * rest. Nothing does that on Windows: without SystemRoot PowerShell does not
 * even start, and npm needs APPDATA. Names are case-insensitive there (`Path`
 * and `PATH` are one variable), so an override replaces any spelling.
 */
export function windowsTerminalEnv(
  overrides: Record<string, string | undefined>,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env = new Map<string, [string, string]>()
  for (const [key, value] of [...Object.entries(sanitizedSpawnEnv({}, base)), ...Object.entries(overrides)]) {
    if (value !== undefined) env.set(key.toUpperCase(), [key, value])
  }
  return Object.fromEntries(env.values())
}

/**
 * Kill a spawned command's whole process tree, cross-platform.
 *  - Windows: `taskkill /T /F` (posix process-group signals don't exist).
 *  - posix: SIGTERM the process group (negative pid), SIGKILL survivors.
 *
 * Takes the ChildProcess (not a bare pid) so the delayed SIGKILL can be
 * cancelled the instant the child exits, and only escalates while the child is
 * still running — otherwise a `-pid` SIGKILL 1s later could hit an unrelated
 * process group that the OS assigned the recycled pid to (pid-reuse TOCTOU).
 */
export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (isWindows) {
    try {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" })
    } catch {
      /* already gone */
    }
    return
  }
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig)
    } catch {
      try {
        process.kill(pid, sig)
      } catch {
        /* already exited */
      }
    }
  }
  signal("SIGTERM")
  const timer = setTimeout(() => {
    // Only escalate if THIS child is still running. Once it has exited, exitCode
    // is set — signalling the (possibly recycled) pid then would be a misfire.
    if (child.exitCode === null && child.signalCode === null) signal("SIGKILL")
  }, 1000)
  if (typeof timer.unref === "function") timer.unref()
  child.once("exit", () => clearTimeout(timer))
}
