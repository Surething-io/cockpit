/**
 * Constraint: SessionWaitEndsOnServerStates (state machine, L3) — PDR-0004.
 *
 * `cockpit session <sid> wait` owns the poll loop the skills used to copy.
 * Over every status the server can report (SESSION_RUN_STATUSES):
 *   - `running` keeps it waiting; any other status ends the wait and is what
 *     `--json` reports;
 *   - a budget that runs out ends it with status `running` and exit 0 — "still
 *     going", not an outcome;
 *   - a failing call (5xx) is retried, never reported as an outcome;
 *   - a rejected call (4xx: wrong id) ends it at once with exit 2.
 * `--poll-ms` shortens the interval so the check runs fast.
 *
 * Why: three copies of a ~70-line bash loop (dl, session-run, bot-run) each
 * encoded the terminal states and the "a failed call is not a result" rule by
 * hand; a new server status would have had to be added to all three.
 */
import { afterAll, describe, expect, it } from 'vitest';
import * as delegation from '../packages/shared/effect-services/src/delegation';
import { PROBE_SESSION_ID, cleanupAll, runCli, startStub } from './cliHarness';

afterAll(cleanupAll);

const STATUSES = (delegation as { SESSION_RUN_STATUSES?: readonly string[] }).SESSION_RUN_STATUSES;
const wait = (extra: string[] = []) =>
  ['session', PROBE_SESSION_ID, 'wait', '--poll-ms', '20', '--budget', '3', '--json', ...extra];

/** A stub whose status endpoint answers `seq` in order, then repeats the last. */
async function statusStub(seq: Array<{ status?: number; body: unknown }>) {
  let i = 0;
  return startStub((hit) => {
    if (!hit.url.startsWith('/api/sessions/status')) return undefined;
    return seq[Math.min(i++, seq.length - 1)];
  });
}
/** Run the wait; a fall-through into bin/cockpit.mjs's project-path branch is its own failure. */
async function runWait(port: number, extra: string[] = []) {
  const r = await runCli(wait(extra), { port });
  expect(r.fellThrough, '`cockpit session` is not a command yet').toBe(false);
  return r;
}
const report = (status: string) => ({
  body: { sessionId: PROBE_SESSION_ID, status, lastReply: `reply-${status}`, lastReplyTruncated: false, link: 'x' },
});

describe('SessionWaitEndsOnServerStates', () => {
  it('the server exports its status set as a value, and it includes running', () => {
    expect(STATUSES, 'SESSION_RUN_STATUSES is not exported from delegation.ts').toBeDefined();
    expect(STATUSES).toContain('running');
  });

  for (const status of (STATUSES ?? []).filter((s) => s !== 'running')) {
    it(`running, running, ${status} → ends on ${status}`, async () => {
      const { port, hits } = await statusStub([report('running'), report('running'), report(status)]);
      const r = await runWait(port);
      expect(r.code, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout).status).toBe(status);
      expect(hits.filter((h) => h.url.startsWith('/api/sessions/status')).length).toBe(3);
    });
  }

  it('a budget that runs out ends with running and exit 0', async () => {
    const { port } = await statusStub([report('running')]);
    const r = await runWait(port, ['--budget', '1']);
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).status).toBe('running');
  });

  it('a failing call is retried, not reported', async () => {
    const { port } = await statusStub([{ status: 500, body: { error: 'boom', tag: 'InternalError' } }, report('done')]);
    const r = await runWait(port);
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).status).toBe('done');
  });

  it('a rejected call ends the wait at once with exit 2', async () => {
    const { port, hits } = await statusStub([{ status: 404, body: { error: 'no such session', tag: 'NotFoundError' } }]);
    const r = await runWait(port);
    expect(r.code).toBe(2);
    expect(hits.filter((h) => h.url.startsWith('/api/sessions/status')).length).toBe(1);
  });
});
