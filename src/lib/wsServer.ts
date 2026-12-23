/**
 * WebSocket Server — dispatch only.
 *
 * The WS handlers live in src/lib/effect/; this file only owns WS upgrade,
 * route dispatch, and the broadcast helper.
 *
 * Handler implementations: src/lib/effect/{globalStateHandler,fileWatchHandler,
 * terminalFollowHandler,browserHandler,terminalHandler}.ts
 */
import { IncomingMessage } from 'http';
import { Duplex } from 'stream';
import { WebSocketServer, WebSocket } from 'ws';
import { WS_PER_MESSAGE_DEFLATE } from './wsCompression';
import { parse } from 'url';
import { runGlobalStateHandler } from './effect/globalStateHandler';
import { runFileWatchHandler } from './effect/fileWatchHandler';
import { runTerminalFollowHandler } from './effect/terminalFollowHandler';
import { runBrowserHandler } from './effect/browserHandler';
import { runBrowserExtHandler } from './effect/browserExtHandler';
import { timingSafeEqual } from 'crypto';
import { runTerminalHandler } from './effect/terminalHandler';
import { runBashHandler } from './effect/bashStreamHandler';
import { runSessionStreamHandler } from './effect/sessionStreamHandler';
import { wireCodeIndexToFileWatcher } from './codeIndexSync';
import { recoverStashedTranscripts } from '@cockpit/feature-agent/server/engines/shared/noHistoryTranscript';
import { recoverStashedCodexRollouts } from '@cockpit/feature-agent/server/engines/shared/noHistoryRollout';
// globalStateClients + broadcastToGlobalState live in a side-effect-free module so API
// routes can broadcast without importing this server.
import { globalStateClients, broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import {
  createConnectedDevices, publishConnectedDevices, type DevicePeer,
} from '@cockpit/feature-workspace/server/connectedDevices';


// Re-exported for existing callers that import it from here.
export { broadcastToGlobalState };

// Wire fileWatcher → codeIndex lazy sync. wsServer is on the guaranteed
// server-boot path, so calling this at module top-level runs it exactly once
// per process. `wireCodeIndexToFileWatcher` is itself idempotent.
wireCodeIndexToFileWatcher();

// Fold back any history stashed by an "independent task" turn that never finished (crash
// or kill). Until this runs, the affected session may be missing from session lists or
// have only a stub rollout. Same boot-path reasoning as above; the sweeps are idempotent
// and no-ops when nothing was left behind.
try {
  const transcriptRepaired = recoverStashedTranscripts();
  const codexRepaired = recoverStashedCodexRollouts();
  if (transcriptRepaired > 0 || codexRepaired > 0) {
    console.log(
      `[cockpit] recovered ${transcriptRepaired} session transcript(s) and ${codexRepaired} Codex rollout(s) from interrupted independent task(s)`,
    );
  }
} catch (err) {
  console.error('[cockpit] independent-task recovery sweep failed:', err);
}

// ─────────────────────────────────────────────────────────
// WSS + client set are pinned to globalThis so a second module realm (Next.js
// custom-server topology, dev-mode HMR, dist/wsServer.mjs vs the bundled copy
// inside .next/server) cannot create a parallel WebSocketServer or a parallel
// client Set. Two WSS instances would each register their own 'connection'
// handler on the same upgrade, causing every WS message to be dispatched
// twice; two client Sets would mean broadcastToGlobalState reaches only half
// the connected UIs.
// ─────────────────────────────────────────────────────────

/**
 * Extra same-origin check for the /ws/bash upgrade: the WS `Origin` header must
 * match the request `Host`, and a missing/unparseable Origin is rejected.
 *
 * This is NOT the boundary. Every upgrade has already passed `checkOriginGate`
 * in src/lib/auth.ts (run first in server.mjs), which rejects a mismatched
 * Origin and an unexpected Host but lets a missing Origin through. The only
 * thing this adds is refusing non-browser clients that send no Origin at all.
 * No preview surface renders in an opaque origin today — HTML previews and
 * console browser bubbles are all same-origin with no sandbox attribute — so
 * `Origin: null` is not a case this codebase currently produces.
 */
function isSameOriginWs(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * /ws/browser-ext is reached by the OpenCockpit Bridge native host
 * (bin/bridge-host.mjs), a local process with no Origin header — so the origin
 * gate alone would let any local process in. It must present the per-boot
 * token server.mjs published in ~/.cockpit/bridge/instances/<port>.json
 * (owner-only). A browser page sends an Origin and never knows the token.
 */
function hasBridgeToken(token: unknown, origin: string | undefined): boolean {
  const expected = process.env.COCKPIT_BRIDGE_TOKEN;
  if (!expected || typeof token !== 'string' || origin) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const g_ws = globalThis as unknown as {
  __cockpitWss?: WebSocketServer;
};

const devices = createConnectedDevices();

export function startConnectedDeviceTracking() {
  publishConnectedDevices(devices.read);
}

const wss: WebSocketServer = g_ws.__cockpitWss ?? (() => {
  const server = new WebSocketServer({ noServer: true, perMessageDeflate: WS_PER_MESSAGE_DEFLATE });
  g_ws.__cockpitWss = server;

  // Listener registered exactly once — re-registering on a second module load
  // would dispatch each connection twice (same WSS instance, two listeners).
  server.on('connection', (ws: WebSocket, req: IncomingMessage, trackDevice?: ReturnType<typeof devices.observe>) => {
    const { pathname, query } = parse(req.url || '', true);

    if (pathname === '/ws/watch') {
      runFileWatchHandler(ws, query.cwd as string);
    } else if (pathname === '/ws/global-state') {
      // Keep globalStateClients populated so broadcastToGlobalState can reach this socket
      globalStateClients.add(ws);
      ws.on('close', () => globalStateClients.delete(ws));
      // `?limit=N` widens the snapshot past the default 20 (the mobile list asks
      // for everything retained). Clamped server-side by what state.json keeps.
      const limit = Number(query.limit);
      runGlobalStateHandler(ws, Number.isInteger(limit) && limit > 0 ? limit : undefined, trackDevice);
    } else if (pathname === '/ws/terminal') {
      runTerminalHandler(ws, query.projectCwd as string);
    } else if (pathname === '/ws/bash') {
      // RCE channel — only same-origin embedders may connect. A cross-site page
      // was already rejected by checkOriginGate (auth.ts); this adds "Origin
      // required". HTML previews and console bubbles carry Origin === host and
      // pass. There is no "untrusted preview" tier: every local .html rendered
      // by this app is same-origin, so it passes whether or not we injected the
      // SDK into it — a page can hand-roll its own WebSocket. That is why the
      // decision of WHAT to preview is the security decision.
      if (!isSameOriginWs(req)) {
        try { ws.close(4403, 'forbidden origin'); } catch { /* ignore */ }
      } else {
        runBashHandler(ws, query.cwd as string | undefined);
      }
    } else if (pathname === '/ws/browser') {
      runBrowserHandler(
        ws,
        query.fullId as string,
        query.projectCwd as string | undefined,
        query.tabId as string | undefined,
      );
    } else if (pathname === '/ws/browser-ext') {
      if (!hasBridgeToken(query.token, req.headers.origin)) {
        try { ws.close(4401, 'bad bridge token'); } catch { /* ignore */ }
      } else {
        runBrowserExtHandler(ws);
      }
    } else if (pathname === '/ws/terminal-follow') {
      runTerminalFollowHandler(ws, query.id as string);
    } else if (pathname === '/ws/session-stream') {
      runSessionStreamHandler(ws, query.sessionId as string);
    }
  });

  return server;
})();

/**
 * Handle HTTP upgrade requests, only accept /ws/ paths
 * Returns true if handled, false if not a ws path
 */
export function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, remotePeer?: DevicePeer): boolean {
  const { pathname } = parse(req.url || '', true);

  if (
    pathname === '/ws/watch' ||
    pathname === '/ws/global-state' ||
    pathname === '/ws/terminal' ||
    pathname === '/ws/bash' ||
    pathname === '/ws/browser' ||
    pathname === '/ws/browser-ext' ||
    pathname === '/ws/terminal-follow' ||
    pathname === '/ws/session-stream'
  ) {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const trackDevice = pathname === '/ws/global-state' && remotePeer
        ? devices.observe(remotePeer, req.headers['user-agent'])
        : undefined;
      wss.emit('connection', ws, req, trackDevice);
    });
    return true;
  }

  return false;
}
