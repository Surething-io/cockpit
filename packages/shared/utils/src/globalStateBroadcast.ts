/**
 * In-process broadcast to all /ws/global-state clients.
 *
 * Here rather than beside the WS server (src/lib/wsServer.ts, which has top-level
 * side effects) so that any package's API route can push a global-state event. The
 * client Set is pinned to globalThis: the WS server realm (server.mjs) fills it on
 * connect, and route realms (Next bundle) read the SAME set — same rationale as the
 * run registry in sessionRunHub.ts. Its own subpath, not in the barrel: server only.
 */

import { RESOURCE_CHANGED, type SharedResource } from './resourceChange';

/** What this needs of a `ws` WebSocket. */
export interface GlobalStateClient {
  readyState: number;
  send(data: string): void;
}

/** WebSocket.OPEN */
const OPEN = 1;

const g = globalThis as unknown as { __cockpitGlobalStateClients?: Set<GlobalStateClient> };

export const globalStateClients: Set<GlobalStateClient> =
  g.__cockpitGlobalStateClients ?? (g.__cockpitGlobalStateClients = new Set<GlobalStateClient>());

/** Broadcast a message to all /ws/global-state clients. */
export function broadcastToGlobalState(msg: Record<string, unknown>): void {
  const data = JSON.stringify(msg);
  for (const ws of globalStateClients) {
    if (ws.readyState !== OPEN) continue;
    // A dying socket must not keep the message from the others; it drops out on its own.
    try { ws.send(data); } catch { /* see above */ }
  }
}

/** Tell every window to read a shared list again (see resourceChange.ts). */
export function announceResource(resource: SharedResource): void {
  broadcastToGlobalState({ type: RESOURCE_CHANGED, resource });
}
