import { rmSync } from 'node:fs';
import { Effect } from 'effect';
import { afterAll, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-ask-test-${process.pid}`;
  process.env.COCKPIT_HOME = dir;
  return dir;
});

import { redactSecrets } from '@cockpit/shared-utils/redactSecrets';
import { answerSecret, listExternalSecrets } from '@cockpit/feature-agent/server/secretRequests';
import { getRunSnapshot, markRunIdle, releaseRun, startRun } from '@cockpit/feature-agent/server/sessionRunHub';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { POST } from './route';

afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

/** Answer the next board card, and return what it showed. */
const answerNext = async (value: string | null) => {
  const card = await vi.waitFor(() => {
    const [first] = listExternalSecrets();
    expect(first).toBeDefined();
    return first;
  }, { timeout: 8000 });
  await Effect.runPromise(answerSecret(card.id, value));
  return card;
};

describe('cockpit ask', () => {
  it('shows the question on the board and prints the answer, which is not treated as a secret', async () => {
    const port = await serveRoutes({ 'POST /api/ask': POST });
    const cli = runCli(['ask', 'Deploy', 'now?', '--option', 'Deploy it', '--option', 'Later', '--detail', '3 commits', '--as', 'helper'], { port });
    const card = await answerNext('Deploy it');
    expect(card).toMatchObject({ prompt: 'Deploy now?', caller: 'helper', question: { options: ['Deploy it', 'Later'], detail: '3 commits' } });
    expect(await cli).toMatchObject({ code: 0, stdout: 'Deploy it\n' });
    expect(redactSecrets('Deploy it')).toBe('Deploy it');
  });

  it('exits 1 with nothing on stdout when the user declines', async () => {
    const port = await serveRoutes({ 'POST /api/ask': POST });
    const cli = runCli(['ask', 'Go?'], { port });
    await answerNext(null);
    expect(await cli).toMatchObject({ code: 1, stdout: '' });
    const json = runCli(['ask', 'Go?', '--json'], { port });
    await answerNext(null);
    const r = await json;
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ answer: null, outcome: 'cancelled' });
  });

  it('asks in the chat of the run it is called from, and shows the answer there', async () => {
    startRun('ASK-RUN', '/cwd');
    const port = await serveRoutes({ 'POST /api/ask': POST });
    const cli = runCli(['ask', 'A or B?'], { port, env: { COCKPIT_RUN_ID: 'ASK-RUN' } });
    type Frame = { subtype?: string; secretId?: string; prompt?: string; question?: object; answer?: string };
    const frame = (subtype: string) => (getRunSnapshot('ASK-RUN')?.events as Frame[]).find((e) => e.subtype === subtype);
    const asked = await vi.waitFor(() => { const f = frame('secret_request'); expect(f).toBeDefined(); return f!; }, { timeout: 8000 });
    expect(asked).toMatchObject({ prompt: 'A or B?', question: {} });
    expect(listExternalSecrets()).toEqual([]);
    await Effect.runPromise(answerSecret(asked.secretId!, 'B'));
    expect(await cli).toMatchObject({ code: 0, stdout: 'B\n' });
    expect(frame('secret_resolved')).toMatchObject({ outcome: 'submitted', answer: 'B' });
    markRunIdle('ASK-RUN', 'idle');
    releaseRun('ASK-RUN');
  });

  it('refuses what a card cannot show', async () => {
    const port = await serveRoutes({ 'POST /api/ask': POST });
    for (const argv of [
      ['ask', '--option', 'A'], ['ask', 'Q?', '--option'], ['ask', 'Q?', '--choice', 'A'],
      ['ask', 'Q?', ...Array.from({ length: 9 }, (_, i) => ['--option', `o${i}`]).flat()],
    ]) expect((await runCli(argv, { port })).code, argv.join(' ')).toBe(2);
    expect(listExternalSecrets()).toEqual([]);
  });
});

describe('--confirm', () => {
  it('shows the exact command and runs it once approved', async () => {
    const remove = vi.fn(async () => new Response(JSON.stringify({ ok: true, link: 'http://localhost:1/x' })));
    const port = await serveRoutes({ 'POST /api/ask': POST, 'DELETE /api/scheduled-tasks': remove });
    const cli = runCli(['task', 'task-1-a', 'rm', '--confirm', '--as', "it's me"], { port });
    const card = await answerNext('yes');
    expect(card).toMatchObject({ command: 'cockpit task task-1-a rm', caller: "it's me", question: { confirm: true, tier: 'destroy' } });
    expect((await cli).code).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
