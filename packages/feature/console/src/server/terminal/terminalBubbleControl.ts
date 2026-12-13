/**
 * Console terminal-bubble lifecycle, driven from outside the UI.
 *
 * `cockpit terminal open "<cmd>"` / `cockpit terminal <id> close` — the
 * terminal counterpart of browserBubbleControl. The spawn itself lives with the
 * server (src/lib/effect/terminalDetached.ts), next to the WS terminal handler,
 * because the shell resolution it shares is there; this file holds the parts
 * that are pure console state: ids, the project's saved env, and teardown.
 *
 * Unlike a browser bubble, a terminal does not need a UI to exist: the process
 * runs server-side, and an open console merely attaches to it.
 */
import { readFile } from "fs/promises"
import { getTerminalEnvPath, toShortId } from "@cockpit/shared-utils"
import { removeHistoryEntry, removeEntryOutput } from "./historyStore"
import { broadcastConsoleDelta } from "./consoleBroadcast"
import { getRunningCommand, killCommand } from "./RunningCommandRegistry"
import { getTerminalByShortId, unregisterTerminal } from "./TerminalBridge"
import { CONSOLE_TAB_ID } from "../plugins/browser/browserBubbleControl"

/** Same shape as the client's generateUniqueCommandId. */
export function newCommandId(): string {
  return `cmd-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
}

/** A terminal's shortId — TerminalBridge keys it on tabId + commandId. */
export function terminalShortId(tabId: string, commandId: string): string {
  return toShortId(tabId + commandId)
}

/**
 * The env the user saved for this project's console (Console → env). The UI
 * passes it with every command it runs; a CLI-started command must get it too,
 * or the same command behaves differently depending on who started it.
 */
export async function readConsoleEnv(
  projectCwd: string,
  tabId: string = CONSOLE_TAB_ID
): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(getTerminalEnvPath(projectCwd, tabId), "utf-8"))
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

export interface TerminalTarget {
  commandId: string
  projectCwd: string
  tabId: string
}

/**
 * Resolve a shortId to a terminal the AI is allowed to operate. Only the live
 * TerminalBridge registry counts — it IS the authorization (a click on the
 * bubble's badge, or `cockpit terminal open` itself). Deliberately no fallback
 * to persisted history: that would let the CLI close any bubble in the project,
 * connected or not.
 */
export function findAuthorizedTerminal(shortId: string): TerminalTarget | null {
  const live = getTerminalByShortId(shortId)
  if (!live?.projectCwd) return null
  return { commandId: live.commandId, projectCwd: live.projectCwd, tabId: live.tabId }
}

/**
 * Destroy a terminal bubble — what the bubble's close button does
 * (DELETE /api/terminal/history): kill the process, drop the history entry and
 * its output file, tell every open console to unmount it. Returns whether the
 * process was still running.
 */
export async function closeTerminalBubble(t: TerminalTarget): Promise<{ killed: boolean; removed: boolean }> {
  const wasRunning = !!getRunningCommand(t.commandId)
  // Kill first, outside the history lock: a command whose placeholder has not
  // landed yet must still die. killCommand tombstones it, so its exit does not
  // write the entry back.
  killCommand(t.commandId)
  const removed = await removeHistoryEntry(t.projectCwd, t.tabId, t.commandId, (entry) =>
    removeEntryOutput(t.projectCwd, entry)
  )
  broadcastConsoleDelta(t.projectCwd, t.tabId, { op: "delete", id: t.commandId })
  unregisterTerminal(t.commandId)
  return { killed: wasRunning, removed: !!removed }
}
