/**
 * Marking a session read — Effect wrappers.
 *
 * Shared by every surface that shows a session's transcript: the desktop tab
 * system (workspace useTabState) and the phone chat (/m MobileChat). Both clear
 * the same two stores — the global-state "unread" dot and the scheduled-task
 * unread flag — through the same server-captured read boundary, so the phone
 * and the desk can never disagree on what counts as "seen".
 */
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"
import { publishTopic } from "@cockpit/effect-react"
import { Topics } from "@cockpit/effect-services"
import type { MarkReadBySessionIdRequest } from "../../contract/scheduledTasks"

const CODEX_THREAD_ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl)?$/i;

export function normalizeCodexSessionId(sessionId: string): string {
  const match = sessionId.match(CODEX_THREAD_ID_RE);
  return match?.[1] ?? sessionId;
}

/** Same session for read purposes: a Codex thread is addressed both by its bare
 *  uuid and by its rollout file name, so the two spellings must compare equal. */
export function matchesReadSession(a: { sessionId: string; engine?: string }, b: { sessionId: string; engine?: string }): boolean {
  if (a.engine && b.engine && a.engine !== b.engine) return false;
  if (a.sessionId === b.sessionId) return true;
  const engine = a.engine ?? b.engine;
  return (engine === 'codex' || (!engine && /rollout-/.test(a.sessionId + b.sessionId)))
    && normalizeCodexSessionId(a.sessionId) === normalizeCodexSessionId(b.sessionId);
}

// ─────────────────────────────────────────────────────────
// global-state (POST update session status)
// ─────────────────────────────────────────────────────────

export const updateSessionStatus = (
  cwd: string,
  sessionId: string,
  status: string,
  read?: { readBefore: number; engine?: string }
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/global-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, sessionId, status, action: "status", ...read }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "updateSessionStatus failed", cause }),
  })


// ─────────────────────────────────────────────────────────
// scheduled-tasks (PATCH mark read by session)
// ─────────────────────────────────────────────────────────

export const markScheduledTasksReadBySession = (
  sessionId: string,
  options: Omit<MarkReadBySessionIdRequest["fields"], "sessionId"> = {}
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/scheduled-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "markReadBySessionId",
          fields: { sessionId, ...options },
        } satisfies MarkReadBySessionIdRequest),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "markScheduledTasksReadBySession failed", cause }),
  }).pipe(Effect.tap(() => Effect.sync(() => publishTopic(Topics.ScheduledTasksChanged, {}))))

/** Capture each side's boundary on the server, then recheck visibility before writing. */
const readBoundary = (url: string): Effect.Effect<number, AppError> => Effect.tryPromise({
  try: async () => {
    const response = await fetch(`${url}?readBoundary=1`, { cache: "no-store" })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const { readBefore } = await response.json() as { readBefore?: number }
    if (typeof readBefore !== "number" || !Number.isFinite(readBefore)) throw new Error("Invalid read boundary")
    return readBefore
  },
  catch: (cause) => new AppError({ message: "Read boundary request failed", cause }),
})

/** Both stores are independent: a failure on one side must not skip the other. */
export const markSessionRead = (
  cwd: string, sessionId: string, engine: string | undefined,
  stillVisible: () => boolean,
): Effect.Effect<number | null> => Effect.suspend(() => {
  if (!stillVisible()) return Effect.succeed(null)
  const acknowledge = (url: string, write: (readBefore: number) => Effect.Effect<void, AppError>) =>
    readBoundary(url).pipe(Effect.flatMap((readBefore) => Effect.suspend(() => stillVisible()
      ? write(readBefore).pipe(Effect.as(readBefore)) : Effect.succeed(null))))
  return Effect.all([
    Effect.either(acknowledge("/api/global-state", (readBefore) =>
      updateSessionStatus(cwd, sessionId, "normal", { readBefore, engine }))),
    Effect.either(acknowledge("/api/scheduled-tasks", (readBefore) =>
      markScheduledTasksReadBySession(sessionId, { cwd, readBefore, engine }))),
  ], { concurrency: "unbounded" }).pipe(Effect.flatMap(([session, tasks]) =>
    Effect.forEach([session, tasks], (result) => result._tag === "Left"
      ? Effect.logWarning("Session read failed").pipe(Effect.annotateLogs({ sessionId, cause: result.left }))
      : Effect.void).pipe(Effect.as(session._tag === "Right" ? session.right : null))))
})
