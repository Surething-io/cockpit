/**
 * Constraint: SecretsScrubbedOnEveryExit (invariant, L4 — one choke point per exit).
 *
 * A secret Cockpit holds — a credential file's key, a secret-named environment
 * variable, the access token — never leaves the server process inside text Cockpit
 * itself produced, on any of the four exits:
 *   1. a run's status events (error / result / system …) — orchestrator ctx.emit;
 *   2. an API route's error body — effect-runtime handler / errorToResponse;
 *   3. cockpit.log — effect-core fileLogger;
 *   4. server.log (stdout/stderr) — the console wrapper server.mjs installs.
 * And the registry stays current: a saved credential is covered at once, a cleared or
 * rotated one stops being scrubbed (writeJsonFile), and startup covers what is
 * already on disk (loadSecretValues).
 *
 * Why: provider gateways echo the request in their errors (`?key=`, `Authorization:`),
 * formatProviderError deliberately surfaces the provider's error body, and database
 * clients put the connection URL — password included — in their messages. Each of
 * those used to reach the chat bubble, the toast or the log verbatim.
 *
 * Per exit the check uses a fresh key: registering is the contract, so a value Cockpit
 * never registered is only covered by the shape patterns (redactSecrets.test.ts).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'cockpit-redact-'));
const home = join(root, 'cockpit');
mkdirSync(home);
process.env.COCKPIT_HOME = home;

let utils: typeof import('../packages/shared/utils/src/index');
let redact: typeof import('../packages/shared/utils/src/redactSecrets.mjs');

beforeAll(async () => {
  utils = await import('../packages/shared/utils/src/index');
  redact = await import('../packages/shared/utils/src/redactSecrets.mjs');
});

const freshKey = (tag: string) => `sec${tag}${Math.random().toString(36).slice(2)}9Q`;

async function registerViaCredentialFile(key: string): Promise<void> {
  await utils.writeJsonFile(utils.KIMI_CREDENTIALS_FILE, { apiKey: key });
}

describe('the registry follows the credential files', () => {
  it('a saved key is scrubbed at once; a cleared one is not any more', async () => {
    const key = freshKey('save');
    await registerViaCredentialFile(key);
    expect(redact.redactSecrets(`echo ${key}`)).toBe(`echo ${redact.MARK}`);
    const rotated = freshKey('rot');
    await utils.writeJsonFile(utils.KIMI_CREDENTIALS_FILE, { apiKey: rotated });
    expect(redact.redactSecrets(`echo ${key}`)).toBe(`echo ${key}`);
    expect(redact.redactSecrets(`echo ${rotated}`)).toBe(`echo ${redact.MARK}`);
  });

  it('startup registers every credential file already on disk', async () => {
    const key = freshKey('disk');
    mkdirSync(join(home, 'glm'), { recursive: true });
    writeFileSync(utils.GLM_CREDENTIALS_FILE, JSON.stringify({ apiKey: key }));
    expect(redact.redactSecrets(key)).toBe(key);
    await utils.loadSecretValues();
    expect(redact.redactSecrets(key)).toBe(redact.MARK);
  });
});

describe('every exit is scrubbed', () => {
  it('1. run status events (orchestrator ctx.emit)', async () => {
    const key = freshKey('run');
    await registerViaCredentialFile(key);
    const { dispatchChat } = await import('../packages/feature/agent/src/server/engines/orchestrator');
    const { getRunSnapshot, isRunActive } = await import('../packages/feature/agent/src/server/sessionRunHub');
    const runId = `redact-${Date.now()}`;
    const out = await dispatchChat(
      { name: 'fake', runner: { run: async () => { throw Object.assign(new Error('Unauthorized'), { statusCode: 401, responseBody: `{"error":{"message":"bad key ${key}"}}` }); } } },
      { prompt: 'hi', runId },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const t0 = Date.now();
    while (isRunActive(out.runKey) && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 5));
    const text = JSON.stringify(getRunSnapshot(out.runKey)?.events ?? []);
    expect(text).toContain('bad key');
    expect(text).not.toContain(key);
  });

  it('2. API route error bodies (handler)', async () => {
    const key = freshKey('http');
    await registerViaCredentialFile(key);
    const { Effect } = await import('effect');
    const { AppError, DBError } = await import('../packages/shared/effect-core/src/index');
    const { handler } = await import('../packages/shared/effect-runtime/src/next');
    for (const failure of [
      new AppError({ message: `provider said: key ${key} invalid` }),
      new DBError({ db: 'pg', op: 'connect', cause: new Error('connect ECONNREFUSED postgres://admin:hunter2hunter2@db:5432/app') }),
    ]) {
      const res = await handler(() => Effect.fail(failure))(new Request('http://localhost/x'));
      const body = await res.text();
      expect(body).not.toContain(key);
      expect(body).not.toContain('hunter2hunter2');
      expect(body).toContain(redact.MARK);
    }
  });

  it('3. cockpit.log (effect-core file logger)', async () => {
    const key = freshKey('log');
    await registerViaCredentialFile(key);
    const { Effect } = await import('effect');
    const { LoggerLiveProd } = await import('../packages/shared/effect-core/src/logger');
    const file = join(root, 'cockpit.log');
    await Effect.runPromise(
      Effect.logError(`provider error ${key}`).pipe(
        Effect.annotateLogs('cause', { url: `https://api.example.com/v1?key=${key}` }),
        Effect.provide(LoggerLiveProd(file)),
      ),
    );
    let text = '';
    for (let i = 0; i < 100 && !text.includes('provider error'); i++) {
      await new Promise((r) => setTimeout(r, 10));
      try { text = readFileSync(file, 'utf8'); } catch { /* not yet written */ }
    }
    expect(text).toContain('provider error');
    expect(text).not.toContain(key);
  });

  it('4. server.log (the console wrapper)', async () => {
    const key = freshKey('con');
    await registerViaCredentialFile(key);
    const seen: string[] = [];
    const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
    for (const m of Object.keys(saved) as Array<keyof typeof saved>) console[m] = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); };
    const guard = Symbol.for('cockpit.redactSecrets.console');
    const g = globalThis as Record<symbol, unknown>;
    const wasInstalled = g[guard];
    delete g[guard];
    try {
      const { installConsoleRedaction } = await import('../packages/shared/utils/src/redactConsole.mjs');
      installConsoleRedaction();
      console.error('[engine:x] run error:', new Error(`401 for key ${key}`));
      console.log('%s', `Authorization: Bearer ${key}`);
    } finally {
      Object.assign(console, saved);
      g[guard] = wasInstalled;
    }
    expect(seen.join('\n')).toContain('run error');
    expect(seen.join('\n')).not.toContain(key);
  });
});
