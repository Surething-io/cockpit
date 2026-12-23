/**
 * In-process broadcast to all /ws/global-state clients.
 *
 * Here rather than beside the WS server (src/lib/wsServer.ts, which has top-level
 * side effects) so that any package's API route can push a global-state event. The
 * client Set is one per process: the WS server realm (server.mjs) fills it on
 * connect, and route realms (Next bundle) read the SAME set — same rationale as the
 * run registry in sessionRunHub.ts. Its own subpath, so that a caller does not load AppRuntime.
 */

import { RESOURCE_CHANGED, type SharedResource } from '@cockpit/shared-utils/resourceChange';
import { processState } from './processState';

/** What this needs of a `ws` WebSocket. */
export interface GlobalStateClient {
  readyState: number;
  send(data: string): void;
}

/** WebSocket.OPEN */
const OPEN = 1;

export const globalStateClients = processState('globalStateClients', () => new Set<GlobalStateClient>());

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
