/**
 * Constraint: AgentStoreEnvSingleList (architecture rule).
 *
 * Every environment variable that relocates an agent CLI's own store is listed in
 * AGENT_STORE_ENV_KEYS (packages/shared/utils/src/agentStoreEnv.mjs). Children of this
 * server that rebuild their env pass the whole list on; isolated runs (this test suite,
 * the website tour) drop the whole list.
 *
 * Why: the server, the Console and the isolated runs each named these variables by hand.
 * One added in a single place left the Console resuming sessions from another directory,
 * and let tests that only replace HOME write into the developer's real history.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_STORE_ENV_KEYS } from '../packages/shared/utils/src/agentStoreEnv.mjs';
import { buildChildEnv } from '../src/lib/effect/terminalHandler';

const ROOT = join(__dirname, '..');
// Same naming shape, but not an agent's store.
const NOT_AGENT_STORES = new Set(['COCKPIT_HOME', 'XDG_CONFIG_HOME']);
const STORE_ENV_READ = /\benv(?:\.|\[['"])([A-Z][A-Z0-9_]*_(?:HOME|CONFIG_DIR))\b/g;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\.|mock-/.test(entry.name)) yield path;
  }
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('AgentStoreEnvSingleList', () => {
  it('lists every agent store variable the code reads', () => {
    const read = new Set<string>();
    for (const dir of ['packages', 'src', 'bin']) {
      for (const file of sources(join(ROOT, dir))) {
        for (const [, key] of readFileSync(file, 'utf8').matchAll(STORE_ENV_READ)) read.add(key);
      }
    }
    // The scan itself must still find the reads it is guarding.
    expect(read).toContain('CODEX_HOME');
    expect([...read].filter((key) => !NOT_AGENT_STORES.has(key) && !AGENT_STORE_ENV_KEYS.includes(key))).toEqual([]);
  });

  it('starts the test suite without any of them', () => {
    expect(AGENT_STORE_ENV_KEYS.filter((key) => process.env[key] !== undefined)).toEqual([]);
  });

  it('passes each one to Console commands, and only when it is set', () => {
    for (const key of AGENT_STORE_ENV_KEYS) expect(buildChildEnv()).not.toHaveProperty(key);
    for (const key of AGENT_STORE_ENV_KEYS) vi.stubEnv(key, `/stores/${key}`);
    const env = buildChildEnv();
    for (const key of AGENT_STORE_ENV_KEYS) expect(env[key]).toBe(`/stores/${key}`);
    expect(buildChildEnv({ CODEX_HOME: '/caller' }).CODEX_HOME).toBe('/caller');
  });
});
