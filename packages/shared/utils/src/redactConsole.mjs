/**
 * Server-only half of redactSecrets.mjs: route console output through it.
 * server.mjs installs this first thing, so server.log (the server's stdout and
 * stderr) never carries a registered secret or a recognisable token.
 */
import { format } from 'node:util';
import { redactSecrets } from './redactSecrets.mjs';

const CONSOLE_KEY = Symbol.for('cockpit.redactSecrets.console');

/**
 * Route console.log/info/warn/error/debug through redactSecrets. The arguments
 * are formatted exactly as console would (util.format), scrubbed, and written
 * as one string. Idempotent.
 */
export function installConsoleRedaction() {
  const g = /** @type {any} */ (globalThis);
  if (g[CONSOLE_KEY]) return;
  g[CONSOLE_KEY] = true;
  for (const method of /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug'])) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      if (!args.length) return original();
      original(redactSecrets(format(...args)));
    };
  }
}
