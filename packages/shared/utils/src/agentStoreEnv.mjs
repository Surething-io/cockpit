/**
 * Variables that move an agent CLI's own store (sessions, config) away from its default
 * under HOME. Cockpit reads history from the same place, so:
 * - a child that gets a rebuilt env must receive the ones that are set;
 * - an isolated run must drop all of them, because they take precedence over HOME.
 *
 * Plain .mjs so vitest.config.ts and the website scripts can import it too.
 * @type {readonly string[]}
 */
export const AGENT_STORE_ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME'];
