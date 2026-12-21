import { buildProjectLink, buildSessionLink } from "@cockpit/shared-utils/sessionLink"
import type { ScheduledTask } from "./scheduledTasks"

/**
 * The tab id of a task created without a chat tab (`cockpit task add`, PDR-0004):
 * it runs in a session of its own, started at its first fire.
 */
export const OWN_SESSION_TAB_ID = "cli"

/**
 * Where the user sees a task's work (the board link a write answers with): its
 * session — except an own-session task that has not fired yet, whose session
 * does not exist until then; that one opens its project.
 */
export function taskLink(task: Pick<ScheduledTask, "cwd" | "sessionId" | "tabId" | "lastResult">): string {
  return task.tabId === OWN_SESSION_TAB_ID && !task.lastResult
    ? buildProjectLink(task.cwd)
    : buildSessionLink(task.cwd, task.sessionId)
}
