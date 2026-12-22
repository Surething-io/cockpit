import { buildProjectLink, buildSessionLink } from "@cockpit/shared-utils/sessionLink"
import type { ScheduledTask } from "./scheduledTasks"
import { isSessionPending } from "../shared/taskLifecycle"

export { OWN_SESSION_TAB_ID, BOUND_SESSION_TAB_ID } from "../shared/taskLifecycle"

/**
 * Where the user sees a task's work (the board link a write answers with): its
 * session — except an own-session task that has not fired yet, whose session
 * does not exist until then; that one opens its project.
 */
export function taskLink(task: Pick<ScheduledTask, "cwd" | "sessionId" | "tabId" | "lastResult">): string {
  return isSessionPending(task)
    ? buildProjectLink(task.cwd)
    : buildSessionLink(task.cwd, task.sessionId)
}
