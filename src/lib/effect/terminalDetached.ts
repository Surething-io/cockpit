/**
 * `cockpit terminal open` — start a console command with no page attached.
 *
 * Kept out of terminalHandler.ts on purpose: that file's `exec` must retire a
 * still-running process before reusing its command id
 * (constraints/one-run-per-command-id.test.ts checks it textually). This path
 * always mints a fresh id, so there is nothing to retire.
 */
import {
  registerCommand,
  spawnPtyInHost,
  spawnPipeInHost,
} from "@cockpit/feature-console/server"
import { commandLaunch } from "@cockpit/shared-utils/commandShell"
import { buildChildEnv } from "./terminalHandler"

/**
 * Start a console command with no page attached — `cockpit terminal open`.
 *
 * Same spawn path as the UI's `exec` (pty-host, so it survives a restart), and
 * the same registration: registerCommand writes the `running: true`
 * placeholder and broadcasts it, and every open console applies that delta by
 * attaching to the live command (useConsoleState's addConsoleEntry). So the
 * bubble shows up wherever the project is open, and with no UI at all the
 * command still runs and `cockpit terminal <id> output|wait` still work.
 *
 * Exit handling needs nothing extra: trackCommand subscribes to the process's
 * own exit and finalizes the history entry.
 */
export async function spawnDetachedCommand(opts: {
  commandId: string
  command: string
  cwd: string
  projectCwd: string
  tabId: string
  usePty: boolean
  env?: Record<string, string>
}): Promise<{ pid: number }> {
  const { commandId, command, cwd, projectCwd, tabId, usePty } = opts
  const env = buildChildEnv(opts.env)
  const timestamp = new Date().toISOString()
  const { file, args } = commandLaunch(command)
  // aiAuthorized: an agent started it, so the agent may drive it.
  const meta = { commandId, command, cwd, projectCwd, tabId, timestamp, aiAuthorized: true }
  if (usePty) {
    const size = { cols: 120, rows: 30 }
    const pty = await spawnPtyInHost({ id: commandId, file, args, cwd, env, ...size, meta })
    registerCommand({ ...meta, pid: pty.pid, ptyProcess: pty, usePty: true, ptySize: size })
    return { pid: pty.pid }
  }
  const child = await spawnPipeInHost({ id: commandId, file, args, cwd, env, meta })
  if (!child.pid) throw new Error("Failed to spawn process")
  registerCommand({ ...meta, pid: child.pid, process: child })
  return { pid: child.pid }
}
