/**
 * A scheduled task's lifecycle rules, shared by the server and the board so the
 * two can never disagree about a task's state. Browser-safe: no IO.
 */

/**
 * The tab id of a task created without a chat tab (`cockpit task add`, PDR-0004):
 * it runs in a session of its own, started at its first fire.
 */
export const OWN_SESSION_TAB_ID = "cli";

/**
 * The tab id of a task moved onto a session that already exists (a task's
 * session is the container its runs land in, and any session can host it).
 * Only OWN_SESSION_TAB_ID means anything to the scheduler; this one just says
 * "not a session still to be started".
 */
export const BOUND_SESSION_TAB_ID = "session";

/** A task whose own session does not exist yet: it starts at the first run. */
export function isSessionPending(task: { tabId?: string; lastResult?: string }): boolean {
  return task.tabId === OWN_SESSION_TAB_ID && !task.lastResult;
}

/**
 * Whether a scheduled task's schedule can still be paused or resumed — the one
 * rule the server enforces and the panel's buttons follow, so a button is never
 * enabled for a request the server will refuse.
 *
 * A finished task has no schedule left: resuming clears `paused` but never
 * `completed`, so either action would report success and change nothing.
 * Re-scheduling is an edit that sets a schedule (which clears `completed`).
 *
 * `completed` is the record's own truth: a once task is marked completed when
 * its run is CLAIMED, so a run still in flight already counts — pausing it
 * could not stop a run that has been sent.
 */
export function canPauseOrResume(task: { completed?: boolean }): boolean {
  return !task.completed;
}
