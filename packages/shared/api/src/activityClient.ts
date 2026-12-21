/**
 * Client-side read of the activity ledger — GET /api/activity, newest first.
 * One line per change a `cockpit` command made (PDR-0004); see
 * packages/shared/utils/src/activityLedger.mjs for how it is recorded.
 */
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"
import { httpJson } from "./httpJson"

export interface ActivityEntry {
  /** Epoch ms the change was answered. */
  readonly at: number
  /** `x-cockpit-caller`: who ran the command (`--as`, COCKPIT_CALLER, or the CLI's guess). */
  readonly caller: string
  /** Registry name: `<domain> <verb>`. */
  readonly command: string
  readonly runId?: string
  /** Where to see the result on the board (`/project?cwd=…`). */
  readonly link?: string
  readonly cwd?: string
}

export const loadActivity = (limit = 200): Effect.Effect<ReadonlyArray<ActivityEntry>, AppError> =>
  httpJson<{ entries: ReadonlyArray<ActivityEntry> }>(`/api/activity?limit=${limit}`, { cache: "no-store" }).pipe(
    Effect.map((body) => body.entries),
  )
