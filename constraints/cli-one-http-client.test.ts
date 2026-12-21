/**
 * Constraint: CliOneHttpClient (invariant, L3) — ADR-0005.
 *
 * Every request a `cockpit <command>` sends to the Cockpit server leaves through
 * bin/cli/client.mjs. Checked by running every registry example with a preload
 * that wraps `fetch` and `http(s).request/get` and records the first stack frame
 * outside the preload: for every request that reached the stub, that frame must
 * be client.mjs.
 *
 * Why: each client carried its own base URL, transport, error handling and exit
 * codes (six of them), so port discovery, the caller header and the exit-code
 * contract could each be fixed in one client and stay broken in the others.
 * Running the commands — rather than grepping for `fetch(` — also catches a
 * request built through a helper, and ignores `fetch` inside help text.
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_PATH, cleanupAll, examplesOf, loadRegistry, runCli, startStub, type Registry } from './cliHarness';

const PRELOAD = `
import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const SELF = import.meta.url;
const TRACE = process.env.CLI_TRACE_FILE;
function origin() {
  const frames = (new Error().stack || '').split('\\n').slice(1);
  for (const f of frames) {
    const m = f.match(/(file:\\/\\/[^\\s)]+?|\\/[^\\s)]+?):\\d+:\\d+/);
    if (!m) continue;
    if (m[1].startsWith(SELF) || m[1] === fileURLToPath(SELF)) continue;
    return m[1].startsWith('file://') ? fileURLToPath(m[1]) : m[1];
  }
  return '?';
}
function record(target) {
  appendFileSync(TRACE, JSON.stringify({ target: String(target), from: origin() }) + '\\n');
}
const realFetch = globalThis.fetch;
globalThis.fetch = function (input, init) {
  record(typeof input === 'string' ? input : input?.url ?? input);
  return realFetch.call(this, input, init);
};
for (const mod of ['http', 'https']) {
  const m = require(mod);
  for (const fn of ['request', 'get']) {
    const real = m[fn];
    m[fn] = function (...args) {
      const a = args[0];
      record(typeof a === 'string' || a instanceof URL ? a : \`\${a?.host ?? a?.hostname}:\${a?.port}\${a?.path ?? ''}\`);
      return real.apply(this, args);
    };
  }
}
syncBuiltinESMExports();
`;

let reg: Registry;
let port: number;
let preloadUrl: string;
let dir: string;
beforeAll(async () => {
  reg = await loadRegistry();
  ({ port } = await startStub());
  dir = mkdtempSync(join(tmpdir(), 'cockpit-cli-trace-'));
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, PRELOAD);
  preloadUrl = pathToFileURL(preload).href;
});
afterAll(cleanupAll);

describe('CliOneHttpClient', () => {
  it('every request any registry command sends to the server comes from bin/cli/client.mjs', async () => {
    const strays: string[] = [];
    let total = 0;
    for (const ex of examplesOf(reg)) {
      const trace = join(dir, `${ex.domain}-${ex.verb.verb}.jsonl`);
      const r = await runCli(ex.argv, { port, nodeArgs: ['--import', preloadUrl], env: { CLI_TRACE_FILE: trace } });
      if (r.fellThrough) { strays.push(`cockpit ${ex.argv.join(' ')}: not a command (read as a project directory)`); continue; }
      if (!existsSync(trace)) continue;
      for (const line of readFileSync(trace, 'utf8').trim().split('\n')) {
        const { target, from } = JSON.parse(line) as { target: string; from: string };
        if (!target.includes(`:${port}`) || target.includes('/api/version')) continue;
        total++;
        if (from !== CLIENT_PATH) strays.push(`cockpit ${ex.argv.join(' ')} → ${target} from ${from}`);
      }
    }
    expect(total, 'no command reached the stub — the check proved nothing').toBeGreaterThan(0);
    expect(strays).toEqual([]);
  }, 300_000);

  // The one client is also the one place that decides to start a server and
  // re-send. It may only do that when the request never left: a reset comes
  // after the server may have acted on it (a delegation, a secret request), and
  // re-sending would act twice — found when a server stopped under a waiting
  // `cockpit secret`, which then started a new one.
  it('re-sends (after starting a server) only a request that was never sent', async () => {
    const { neverSent } = await import(pathToFileURL(CLIENT_PATH).href);
    const fail = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
    const decided = Object.fromEntries(
      ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET']
        .map((code) => [code, neverSent(fail(code))]),
    );
    expect(decided).toEqual({
      ECONNREFUSED: true, ENOTFOUND: true, EHOSTUNREACH: true,
      ECONNRESET: false, EPIPE: false, ETIMEDOUT: false, UND_ERR_SOCKET: false,
    });
    expect(neverSent(new Error('aborted'))).toBe(false);
  });
});
