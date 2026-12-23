/**
 * Cross-browser-tab console sync — server emit side.
 *
 * Pushes a small "console-delta" event to every /ws/global-state client so other
 * browser tabs viewing the same (cwd, tabId) can apply it with last-writer-wins
 * semantics. Deltas carry ONLY bubble-list membership + scalar metadata; PTY/pipe
 * output bytes stay on the per-command terminal WS stream and never travel here.
 */
import { broadcastToGlobalState } from "@cockpit/effect-runtime/server/globalStateBroadcast";

export type ConsoleDelta =
  | { op: "add"; entry: Record<string, unknown> }
  | { op: "rerun"; entry: Record<string, unknown> }
  | { op: "update"; id: string; fields: Record<string, unknown> }
  | { op: "delete"; id: string }
  | { op: "clear" }
  | { op: "reorder"; order: string[] }
  | { op: "rename"; titles: Record<string, string> };

/**
 * Broadcast a console bubble-list change to all global-state clients.
 * `sourceId` (when present) lets the originating tab drop its own echo.
 */
export function broadcastConsoleDelta(
  cwd: string,
  tabId: string,
  delta: ConsoleDelta,
  sourceId?: string,
): void {
  broadcastToGlobalState({ type: "console-delta", cwd, tabId, sourceId, ...delta });
}

/**
 * Tell every global-state client that the set of live terminals changed
 * (spawned, adopted, exited, killed). Carries no payload on purpose: clients
 * refetch `/api/terminal/running`, which also joins the bubble titles, so this
 * hot path never touches the disk.
 */
export function broadcastRunningChanged(): void {
  broadcastToGlobalState({ type: "running-terminals-changed" });
}
