/**
 * handleGlobalState — Effect-based WebSocket handler for the global-state channel.
 *
 * - `Stream.debounce` coalesces bursts of fs events (replaces sending/pendingSend mutex).
 * - `acquireRelease` wraps the fs.watch subscription so it tears down on close.
 * - `Schedule.spaced` drives the heartbeat; the Scope owns all cleanup.
 * - Failures flow as Tagged Errors (WSError | FSError); no bare try/catch.
 */
import { existsSync, mkdirSync } from "fs"
import { basename, dirname } from "path"
import { Effect, Queue, Schedule, Scope, Stream } from "effect"
import type { WebSocket } from "ws"
import { FSError, WSError } from "@cockpit/effect-core"
import type { WSConnection } from "@cockpit/effect-services"
import { fromWebSocket } from "@cockpit/effect-runtime/server"
import { GLOBAL_STATE_FILE } from "@cockpit/shared-utils"
import { hostWatch, type HostWatcher } from "../watchHost"
import { getGlobalSessionsSnapshot } from "@cockpit/feature-agent/server/state/globalState"

import { DEVICE_HEARTBEAT_MS } from "@cockpit/feature-workspace/server/connectedDevices"

const HEARTBEAT_INTERVAL = Schedule.spaced(DEVICE_HEARTBEAT_MS)

/**
 * Build the snapshot (read state.json, sort, attach previews — shared with the
 * /m SSR page via getGlobalSessionsSnapshot) and send it via the connection.
 */
const sendGlobalState = (
  conn: WSConnection,
  limit?: number
): Effect.Effect<void, WSError | FSError> =>
  Effect.gen(function* () {
    const sessions = yield* Effect.tryPromise({
      try: () => getGlobalSessionsSnapshot(limit),
      catch: (cause) =>
        new FSError({ path: GLOBAL_STATE_FILE, op: "read", cause }),
    })

    yield* conn.send({ type: "global-state", data: { sessions } })
  })

/**
 * One directory watch shared by every /ws/global-state socket (top frame + each
 * project iframe), instead of one per socket: a reload used to close all of
 * them at once. Pinned to globalThis for the same dual-module-load reason as
 * fileWatcher.
 */
const sharedStateWatch = ((globalThis as unknown as {
  __cockpitStateWatch?: { watcher: HostWatcher | null; listeners: Set<() => void> }
}).__cockpitStateWatch ??= { watcher: null, listeners: new Set() })

/**
 * Call `onChange` whenever state.json changes; returns a stop function.
 *
 * Watches the DIRECTORY and filters by name, never the file itself: writeJsonFile
 * replaces the file atomically (temp + rename), which gives it a new inode, and on macOS
 * a per-file watch stays bound to the old one and goes quiet after the first write.
 * Exported for constraints/atomic-state-writes.test.ts.
 */
export function watchGlobalStateFile(onChange: () => void): () => void {
  sharedStateWatch.listeners.add(onChange)
  ensureStateWatch()
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    sharedStateWatch.listeners.delete(onChange)
    if (sharedStateWatch.listeners.size === 0 && sharedStateWatch.watcher) {
      sharedStateWatch.watcher.close()
      sharedStateWatch.watcher = null
    }
  }
}

function ensureStateWatch(): void {
  if (sharedStateWatch.watcher || sharedStateWatch.listeners.size === 0) return
  const dir = dirname(GLOBAL_STATE_FILE)
  const name = basename(GLOBAL_STATE_FILE)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const watcher: HostWatcher = hostWatch(dir, {}, (_, filename) => {
    if (filename !== name) return
    for (const fn of [...sharedStateWatch.listeners]) {
      try {
        fn()
      } catch (err) {
        console.error("[ws/global-state] change listener threw:", err)
      }
    }
  }).on("error", (err) => {
    // Every socket shares this watch, so a dead one must not stay dead.
    console.error("[ws/global-state] state dir watch failed:", err)
    if (sharedStateWatch.watcher !== watcher) return
    sharedStateWatch.watcher = null
    Effect.runFork(Effect.sync(ensureStateWatch).pipe(Effect.delay("2 seconds")))
  })
  sharedStateWatch.watcher = watcher
}

/**
 * Enqueue a tick on every state.json change.
 */
const watchStateFile = (
  trigger: Queue.Queue<void>
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => watchGlobalStateFile(() => Effect.runFork(Queue.offer(trigger, undefined)))),
    (stop) => Effect.sync(stop)
  ).pipe(Effect.asVoid)

/**
 * handleGlobalState — Effect entry point.
 *
 * When the Scope closes (WS close or failure), the watcher, heartbeat, and
 * sender fibers are all interrupted automatically.
 */
export const handleGlobalState = (
  conn: WSConnection,
  limit?: number,
  heartbeat = conn.send({ type: "ping" }),
): Effect.Effect<void, WSError | FSError, Scope.Scope> =>
  Effect.gen(function* () {
    // Heartbeat
    yield* Effect.forkScoped(
      Effect.repeat(heartbeat, HEARTBEAT_INTERVAL)
    )

    // trigger queue
    const trigger = yield* Queue.unbounded<void>()

    // File watcher
    yield* watchStateFile(trigger)

    // Prime the queue so an initial state push fires
    yield* Queue.offer(trigger, undefined)

    // Drain trigger: debounce, then send serially
    yield* Stream.fromQueue(trigger).pipe(
      Stream.debounce("50 millis"),
      Stream.mapEffect(() =>
        sendGlobalState(conn, limit).pipe(
          Effect.catchAll((e) =>
            Effect.sync(() => console.error("[ws/global-state]", e))
          )
        )
      ),
      Stream.runDrain
    )
  })

// ─────────────────────────────────────────────────────────
// Bridge for wsServer.ts — launch the Effect program from a raw ws.WebSocket
// ─────────────────────────────────────────────────────────

/**
 * Run a raw WebSocket as an Effect program. Closing the WS releases the
 * entire Scope, cleaning up the heartbeat, watcher, fibers, and any pubsub
 * listeners.
 */
export const runGlobalStateHandler = (
  ws: WebSocket,
  limit?: number,
  trackDevice?: Effect.Effect<() => void, never, Scope.Scope>,
): void => {
  const program = Effect.scoped(
    Effect.gen(function* () {
      const conn = yield* fromWebSocket(ws, "global-state")
      let heartbeat
      if (trackDevice) {
        const refresh = yield* trackDevice
        yield* Effect.acquireRelease(
          Effect.sync(() => ws.on("pong", refresh)),
          () => Effect.sync(() => { ws.off("pong", refresh) }),
        )
        heartbeat = Effect.try({
          try: () => { if (ws.readyState === ws.OPEN) ws.ping() },
          catch: (cause) => new WSError({ proto: "global-state", kind: "send", cause }),
        })
      }
      yield* handleGlobalState(conn, limit, heartbeat)
    })
  )
  // Interrupt the fiber on WS close
  const fiber = Effect.runFork(program)
  ws.on("close", () => {
    Effect.runFork(fiber.interruptAsFork(fiber.id()))
  })
}
