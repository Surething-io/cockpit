/**
 * Process-tree interrupt — the one "stop this command" semantics shared by the
 * bubble's stop button (ws/terminal `interrupt`) and the running-terminals
 * board. SIGTERM the whole tree, SIGKILL whatever is left a second later; on
 * Windows, which has no such signals, end the whole tree at once.
 *
 * Unlike `killCommand` this does NOT tombstone the registry entry: the exit is
 * persisted normally and the bubble stays, showing the command as finished.
 */
import { execFileSync, spawn } from "child_process"
import { join } from "path"
import { isWindows } from "@cockpit/shared-utils"

function getDescendantPids(pid: number): number[] {
  const descendants: number[] = []

  function collect(parentPid: number) {
    try {
      const result = execFileSync("pgrep", ["-P", String(parentPid)], {
        encoding: "utf-8",
        timeout: 3000,
      }).trim()
      const childPids = result.split("\n").filter(Boolean).map(Number)
      for (const cp of childPids) {
        collect(cp)
        descendants.push(cp)
      }
    } catch {
      /* no children */
    }
  }
  collect(pid)
  return descendants
}

/**
 * taskkill walks the tree itself and does not hold up the server. The process
 * table used to be read through PowerShell, which takes seconds to start: past
 * its time limit only the root was ended, and what it had started kept running.
 */
function endWindowsTree(pid: number): void {
  const endRoot = () => {
    try {
      process.kill(pid)
    } catch {
      /* exited */
    }
  }
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe")
  const killer = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  killer.on("error", endRoot)
  killer.on("exit", (code) => {
    if (code !== 0) endRoot()
  })
}

/** End `pid` and everything it started. */
export function interruptPidTree(pid: number): void {
  if (!pid) return
  if (isWindows) return endWindowsTree(pid)
  const allPids = [...getDescendantPids(pid), pid]
  for (const p of allPids) {
    try {
      process.kill(p, "SIGTERM")
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => {
    for (const p of allPids) {
      try {
        process.kill(p, 0)
        process.kill(p, "SIGKILL")
      } catch {
        /* exited */
      }
    }
  }, 1000)
}
