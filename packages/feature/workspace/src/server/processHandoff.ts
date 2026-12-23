/**
 * Hand control to an out-of-process helper that will outlive this server.
 *
 * Shared by /api/update and /api/restart. Both need the same thing: a process
 * that is NOT this one to wait for us to exit and then launch the replacement.
 * For an update that is a hard requirement (a process cannot reinstall the
 * package it runs from). For a restart the reason is different but just as
 * important — it is how the server's ENVIRONMENT survives.
 *
 * Carry the launch environment and the resolved credential for the next
 * boot. A Settings credential is transferred privately for this handoff,
 * including across a package update or rollback.
 *
 * Plain module (not Effect): outside EFFECT.md's enforced globs, same as src/lib/auth.ts.
 */
import { spawn } from "child_process"
import { createServer } from "net"
import { COCKPIT_DIR, sanitizedSpawnEnv } from "@cockpit/shared-utils"
import { accessSettings } from "@cockpit/shared-utils/remoteAccess"
import { installBlocker, stageLocalUpdater, supervisingUnit } from "../../../../../bin/update-control.mjs"

export interface HandoffOptions {
  /** Install directory (COCKPIT_ROOT) — where bin/updater.mjs lives. */
  readonly installRoot: string
  /** Version we are leaving, used for rollback on a failed install. */
  readonly fromVersion: string
  /** Skip the npm install step and only relaunch. */
  readonly restartOnly: boolean
  /**
   * Loopback port the updater should publish live progress on while we are
   * gone. Omit to run without a progress channel.
   */
  readonly statusPort?: number
  readonly updateId?: string
}

/**
 * Reserve a free loopback port by binding :0 and immediately releasing it.
 *
 * There is a microscopic window between our close() and the updater's listen()
 * in which something else could take the port. That is acceptable: the updater
 * treats a bind failure as "no progress channel" and the UI falls back to a
 * local timer, so losing the race costs a progress bar, never an update.
 *
 * Why not let the updater pick its own port: the browser has to be told the
 * number, and this response is the last thing we can say to it before we exit.
 */
export function pickFreePort(): Promise<number | undefined> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once("error", () => resolve(undefined))
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address()
      const port = typeof addr === "object" && addr !== null ? addr.port : undefined
      probe.close(() => resolve(port))
    })
  })
}

/**
 * Stage the helper outside the install directory and launch it detached.
 * Returns after the helper owns the installation lock.
 */
export async function spawnHandoff(opts: HandoffOptions): Promise<number | undefined> {
  const { installRoot, fromVersion, restartOnly, statusPort, updateId } = opts
  const credential = await accessSettings(COCKPIT_DIR)
  const processState = globalThis as { __cockpitHandedOffPid?: number }
  if (processState.__cockpitHandedOffPid) throw new Error("A Cockpit handoff is already running")

  // Refuse while we are still up: past this point the server goes away, and
  // these two would leave it down.
  const blocked = restartOnly ? undefined : installBlocker(installRoot)
  if (blocked) throw new Error(blocked)
  const unit = await supervisingUnit()
  if (unit && !unit.user) {
    throw new Error(`Cockpit runs as the system service ${unit.name}, which it cannot restart itself. Use systemctl over SSH.`)
  }

  // Copy out of the install directory before running: `npm i -g` replaces that
  // directory wholesale and would delete the script mid-run. Harmless for a
  // restart, but keeping one path avoids two subtly different behaviours.
  const updaterPath = stageLocalUpdater(installRoot, COCKPIT_DIR)

  const args = [
    updaterPath,
    "--pid", String(process.pid),
    "--root", installRoot,
    "--home", COCKPIT_DIR,
    "--from", fromVersion,
  ]
  if (restartOnly) args.push("--restart-only")
  if (statusPort) args.push("--status-port", String(statusPort))
  if (updateId) args.push("--update-id", updateId)
  if (unit) args.push("--unit", unit.name)

  // Our unit takes every process in it down with us, so the updater gets a scope
  // of its own. systemd-run execs the command in place: same pid, same IPC channel.
  const [command, commandArgs] = unit
    ? ["systemd-run", ["--user", "--scope", "--collect", "--quiet", "--", process.execPath, ...args]] as const
    : [process.execPath, args] as const
  const child = spawn(command, commandArgs, {
    // Never the install dir: on Windows a process's cwd blocks that directory
    // from being replaced.
    cwd: COCKPIT_DIR,
    // This is Cockpit infrastructure, not a process working in a user's
    // project. Restore PORT explicitly after sanitizedSpawnEnv removes the
    // host-only value; updater.mjs passes it to the replacement server so a
    // custom listening port survives restart/update. Everything else —
    // crucially COCKPIT_TOKEN — rides along too.
    env: sanitizedSpawnEnv({
      PORT: process.env.PORT ?? process.env.COCKPIT_PORT,
      COCKPIT_HANDOFF_TOKEN: credential.external ? undefined : credential.token ?? undefined,
    }),
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  })

  // Exempt it from server.mjs's exit-time child cleanup. That hook runs
  // `pkill -P <server pid>`, and `detached: true` does NOT sever the
  // parent/child link — it only moves the child to a new session and process
  // group. Without this the server kills the process that was supposed to
  // bring it back, leaving the machine with no server at all.
  processState.__cockpitHandedOffPid = child.pid

  try {
    await new Promise<void>((resolve, reject) => {
      const ready = AbortSignal.timeout(5_000)
      ready.addEventListener("abort", () => reject(new Error("Updater did not acknowledge the handoff")), { once: true })
      child.once("error", reject)
      child.once("exit", (code) => reject(new Error(`Updater exited before accepting the handoff (${code})`)))
      child.once("message", (message) => {
        if (typeof message === "object" && message !== null && "ready" in message && message.ready === true) resolve()
        else reject(new Error(
          typeof message === "object" && message !== null && "error" in message && typeof message.error === "string"
            ? message.error : "Updater refused the handoff",
        ))
      })
    })
    return child.pid
  } catch (error) {
    delete processState.__cockpitHandedOffPid
    child.kill()
    throw error
  } finally {
    if (child.connected) child.disconnect()
    child.unref()
  }
}
