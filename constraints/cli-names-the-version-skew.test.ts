/**
 * Constraint: CliNamesTheVersionSkew (invariant, L3) — PDR-0004 / ADR-0005.
 *
 * When the server has no route for a command (it answers the framework's 404,
 * not a JSON error), every registry command:
 *   - exits 2 (usage — the command cannot work against this server);
 *   - says so on stderr naming both versions: the server's (from /api/version)
 *     and the CLI's own.
 * An application 404 (a JSON `{error, tag}` such as "session not found") is a
 * real answer and passes through unchanged.
 *
 * Why: the `cockpit` an agent finds on PATH is whatever package was installed
 * last, and the server it talks to may be another. A newer skill run against
 * an older server got "HTTP 404" — or worse, an older CLI read the command as a
 * project path. The 404 was the only symptom, and it named neither cause.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PROBE_SESSION_ID, ROOT, cleanupAll, examplesOf, loadRegistry, runCli, startStub,
  type Registry,
} from './cliHarness';

let reg: Registry;
beforeAll(async () => { reg = await loadRegistry(); });
afterAll(cleanupAll);

const SERVER_VERSION = '0.0.1-old';
const CLI_VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;

describe('CliNamesTheVersionSkew', () => {
  it('a command the server has no route for names both versions and exits 2', async () => {
    const problems: string[] = [];
    for (const ex of examplesOf(reg)) {
      if (!ex.verb.endpoint) continue;
      const { port } = await startStub((hit) => hit.url.startsWith('/api/version')
        ? { body: { version: SERVER_VERSION } }
        : { status: 404, body: '<!DOCTYPE html><title>404</title>', contentType: 'text/html; charset=utf-8' });
      // A run id so `secret` gets as far as its request; working without one is
      // cli-works-from-any-caller's concern, not this one's.
      const r = await runCli(ex.argv, { port, env: { COCKPIT_RUN_ID: 'probe-run' } });
      const label = `cockpit ${ex.argv.join(' ')}`;
      if (r.fellThrough) { problems.push(`${label}: read as a project directory`); continue; }
      if (r.code !== 2) problems.push(`${label}: exit ${r.code}`);
      if (!r.stderr.includes(`v${SERVER_VERSION}`) || !r.stderr.includes(`v${CLI_VERSION}`)) {
        problems.push(`${label}: stderr does not name both versions: ${r.stderr.trim().slice(0, 160)}`);
      }
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('an application 404 is reported as the server wrote it', async () => {
    const { port } = await startStub((hit) => hit.url.startsWith('/api/version')
      ? { body: { version: SERVER_VERSION } }
      : { status: 404, body: { error: 'Session not found', tag: 'NotFoundError' } });
    const r = await runCli(['session', PROBE_SESSION_ID, 'status'], { port });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('Session not found');
    expect(r.stderr).not.toContain(SERVER_VERSION);
  }, 30_000);
});
