// Single definition of the data dir for the plain-JS side (server.mjs + the
// bin/ CLI). packages/shared/utils/src/paths.ts carries the TypeScript twin for
// app code; that one cannot be shared here without pulling TS into the CLI, but
// there is no reason for the .mjs side to hold two copies of it.
//
// The updater and all plain-JS entry points use the same path resolution.
import { readFileSync } from 'fs';
import { join } from 'path';
import { resolveCockpitHome } from './update-control.mjs';

export const COCKPIT_HOME_DIR = resolveCockpitHome();

export const SERVER_JSON_PATH = join(COCKPIT_HOME_DIR, 'server.json');

/**
 * Port of the server a CLI client should talk to: COCKPIT_PORT (set by the
 * server for everything it spawns) > the port the server that owns this data
 * dir recorded in server.json > 3457. Every `cockpit <subcommand>` client
 * resolves it here, so an isolated instance (COCKPIT_HOME) is found the same
 * way by all of them.
 */
export function serverPort() {
  if (process.env.COCKPIT_PORT) return process.env.COCKPIT_PORT;
  try {
    const { port } = JSON.parse(readFileSync(SERVER_JSON_PATH, 'utf8'));
    if (port) return port;
  } catch {}
  return 3457;
}

/**
 * Port the launcher starts the server on: PORT (what --port sets) > COCKPIT_PORT > 3457.
 */
export function launchPort(env = process.env) {
  return String(env.PORT || env.COCKPIT_PORT || 3457);
}

/**
 * Environment for the server the launcher starts. server.mjs reads only PORT, so the port
 * is always passed on as PORT (constraints/cli-starts-the-server-on-the-port-it-names.test.ts).
 */
export function serverEnv(env = process.env) {
  return { ...env, PORT: launchPort(env) };
}

export const LOG_DIR = join(COCKPIT_HOME_DIR, 'logs');

/**
 * Structured JSON lines from the app's Effect logger
 * (packages/shared/effect-core/src/logger.ts).
 */
export const APP_LOG_PATH = join(LOG_DIR, 'cockpit.log');

/**
 * Raw stdout/stderr of a backgrounded server (`cockpit start`).
 *
 * Deliberately NOT cockpit.log: that file is one JSON object per line and is
 * parsed as such, while this captures plain text (console output, Next's
 * startup banner, a stack trace from a crash). Mixing the two would break any
 * reader of either, and they want different rotation policies — this one is
 * held open as an fd for the life of the process.
 */
export const SERVER_LOG_PATH = join(LOG_DIR, 'server.log');
