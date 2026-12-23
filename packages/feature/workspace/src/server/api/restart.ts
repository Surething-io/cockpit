/** Begin a restart and return the handoff job tracked by /api/update-state. */
import { Effect } from "effect"
import { join } from "path"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { PermissionError, ValidationError } from "@cockpit/effect-core"
import { COCKPIT_DIR } from "@cockpit/shared-utils"
import { spawnHandoff } from "../processHandoff"
import { canRestartInPlace, managedInstallRoot, updateJob } from "../../../../../../bin/update-control.mjs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Long enough for this response to reach the client before we go away. */
const EXIT_DELAY = "300 millis"

export const POST = handler((req) =>
  Effect.gen(function* () {
    if (req.headers.get("x-cockpit-local") !== "1") {
      return yield* new PermissionError({ action: "restart", resource: "server" })
    }

    const installRoot = process.env.COCKPIT_ROOT
    // Older CLIs fall back to bare stop/start on non-2xx. A structured
    // refusal keeps the managed process under its own supervisor.
    if (installRoot && managedInstallRoot(installRoot)) {
      return ok({ ok: false, error: "Restart this installation through its service manager." })
    }
    if (!installRoot || !canRestartInPlace()) {
      return yield* new ValidationError({
        field: "mode",
        reason: "restart is not available for this installation",
      })
    }

    const job = updateJob(process.env.COCKPIT_VERSION ?? "unknown", undefined, "restart")
    yield* Effect.tryPromise({
      try: () =>
        spawnHandoff({
          installRoot,
          fromVersion: job.from,
          restartOnly: true,
          updateId: job.updateId,
        }),
      catch: (e) =>
        new ValidationError({
          field: "handoff",
          reason: `could not stage the restart helper: ${String(e)}`,
        }),
    })

    yield* Effect.forkDaemon(
      Effect.sleep(EXIT_DELAY).pipe(
        Effect.andThen(
          Effect.sync(() => {
            console.log("[restart] handing over; shutting down")
            process.exit(0)
          })
        )
      )
    )

    return ok({
      ok: true,
      ...job,
      pid: process.pid,
      serverId: process.env.COCKPIT_SERVER_ID,
      logPath: join(COCKPIT_DIR, "logs", "updater.log"),
    })
  })
)
