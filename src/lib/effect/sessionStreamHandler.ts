/**
 * handleSessionStream — Effect-based WS handler for /ws/session-stream (#10).
 *
 * On connect: send a snapshot of the in-flight turn (run-snapshot) or run-idle.
 * Then tail live events (run-event) driven by sessionRunHub's listener.
 * Mirrors terminalFollowHandler: acquireRelease wraps the listener, the Scope owns
 * cleanup, heartbeat keeps the socket alive.
 */
import { Effect, Queue, Schedule, Scope, Stream } from "effect"
import type { WebSocket } from "ws"
import { ValidationError, WSError } from "@cockpit/effect-core"
import type { WSConnection } from "@cockpit/effect-services"
import { fromWebSocket } from "@cockpit/effect-runtime/server"
import {
  getRunSnapshot,
  getRunRecoveries,
  getRecoveryDeletions,
  addRunListener,
  getRunInfo,
  type RunEvent,
} from "@cockpit/feature-agent/server/sessionRunHub"
import { compactRunEvent } from "@cockpit/feature-agent/server/api/session/compactImages"

/** Attached images leave as URLs, so a phone gets the run's text without waiting for them. */
const toWire = (key: string, event: unknown): unknown => {
  const run = getRunInfo(key)
  return run ? compactRunEvent(event, run.cwd, run.sessionId ?? key) : event
}

const HEARTBEAT = Schedule.spaced("30 seconds")

export const handleSessionStream = (
  conn: WSConnection,
  sessionId: string
): Effect.Effect<void, WSError | ValidationError, Scope.Scope> =>
  Effect.gen(function* () {
    if (!sessionId) {
      return yield* Effect.fail(
        new ValidationError({ field: "sessionId", reason: "missing" })
      )
    }

    // 1. Subscribe FIRST (buffer into an unbounded queue) so no event that fires between
    //    the snapshot read and the subscription is lost. Overlap with the snapshot is
    //    removed below by the `seq > snapshotSeq` filter — together: gap-free, dup-free.
    const queue = yield* Queue.unbounded<RunEvent>()
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        addRunListener(sessionId, (ev) => {
          Effect.runFork(Queue.offer(queue, ev))
        })
      ),
      (unsub) => Effect.sync(unsub)
    )

    // 2. Snapshot of the in-flight turn (consistent backlog), or idle.
    const snap = getRunSnapshot(sessionId)
    const recoveries = getRunRecoveries(sessionId)
    const snapshotSeq = snap ? snap.seq : -1
    if (snap) {
      yield* conn.send({
        type: "run-snapshot",
        recoveries,
        status: snap.status,
        writerActive: snap.writerActive,
        recoveryDeletions: snap.recoveryDeletions,
        seq: snap.seq,
        // Turn time-boundary: lets clients cut the in-flight turn's disk image by
        // message timestamp instead of by prompt text (see useLiveStream).
        startedAt: snap.startedAt,
        // Turn identity: the viewer scopes this turn's tool-call snapshots by it.
        // Sent explicitly rather than read off the seeded `_human` event, which a
        // turn launched with neither text nor images does not have.
        runId: snap.runId,
        outputTokens: snap.outputTokens,
        // A failed run keeps its images inline: it leaves memory soon, and the engine may
        // never have written them to the transcript.
        events: snap.status === "error" ? snap.events : snap.events.map((event) => toWire(sessionId, event)),
      })
    } else {
      yield* conn.send({ type: "run-idle", recoveries, recoveryDeletions: getRecoveryDeletions(sessionId) })
    }

    // 3. Heartbeat.
    yield* Effect.forkScoped(
      Effect.repeat(conn.send({ type: "ping" }), HEARTBEAT)
    )

    // 4. Live tail — only events strictly after the snapshot.
    yield* Stream.fromQueue(queue).pipe(
      Stream.filter((ev) => ev.seq > snapshotSeq),
      Stream.mapEffect((ev) =>
        conn.send({ type: "run-event", seq: ev.seq, message: toWire(sessionId, ev.message) })
      ),
      Stream.runDrain
    )
  }).pipe(Effect.withSpan("ws.handleSessionStream", { attributes: { sessionId } }))

// Bridge for wsServer.ts
export const runSessionStreamHandler = (
  ws: WebSocket,
  sessionId: string
): void => {
  const program = Effect.scoped(
    Effect.gen(function* () {
      const conn = yield* fromWebSocket(ws, "session-stream")
      yield* handleSessionStream(conn, sessionId)
    })
  ).pipe(
    Effect.catchTag("ValidationError", (e) =>
      Effect.sync(() => ws.close(4400, e.reason))
    ),
    Effect.catchAll((e) =>
      Effect.logError("[ws/session-stream]").pipe(
        Effect.annotateLogs("error", JSON.stringify(e))
      )
    )
  )
  const fiber = Effect.runFork(program)
  ws.on("close", () => {
    Effect.runFork(fiber.interruptAsFork(fiber.id()))
  })
}
