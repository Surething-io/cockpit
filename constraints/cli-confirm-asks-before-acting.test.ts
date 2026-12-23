/**
 * Constraint: CliConfirmAsksBeforeActing (invariant, property over verbs, L3) — PDR-0004.
 *
 * With `--confirm`, every registry verb first asks the user (POST /api/ask,
 * naming the command it is about to run) and
 *   - not approved — declined, expired, any other answer, an error — it sends
 *     nothing else and does not exit 0;
 *   - approved, it runs as it does without the option;
 *   - the ask itself is not on the activity ledger (no x-cockpit-command).
 * And every verb has a known tier: `look` exactly when it does not write.
 *
 * Why: an agent that manages Cockpit for the user must be able to ask before a
 * step that cannot be undone. A verb that acts first, or one that reads "no
 * answer" as yes, is worse than having no option at all.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENERIC_BODY, SHAPED_BODIES, cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry } from './cliHarness';

let reg: Registry;
beforeAll(async () => { reg = await loadRegistry(); });
afterAll(cleanupAll);

const isAsk = (url: string) => url.split('?')[0] === '/api/ask';

describe('CliConfirmAsksBeforeActing', () => {
  it('not approved: nothing but the question reaches the server', async () => {
    const refusals = [
      { body: { value: null, outcome: 'cancelled' } }, { body: { value: null, outcome: 'expired' } },
      { body: { value: 'no', outcome: 'submitted' } }, { body: {} }, { status: 400, body: { error: 'x' } },
    ];
    const problems: string[] = [];
    let n = 0;
    for (const p of probesOf(reg)) {
      const refusal = refusals[n++ % refusals.length];
      const { port, hits } = await startStub(() => refusal);
      const r = await runCli([...p.argv, '--confirm'], { port });
      const where = `cockpit ${p.argv.join(' ')} --confirm (${JSON.stringify(refusal)})`;
      if (!r.code) problems.push(`${where}: exit ${r.code}`);
      if (hits.length !== 1 || !isAsk(hits[0].url)) problems.push(`${where}: sent ${hits.map((h) => `${h.method} ${h.url}`).join(', ') || 'nothing'}`);
      else {
        if (hits[0].headers['x-cockpit-command']) problems.push(`${where}: the question is on the ledger`);
        const asked = JSON.parse(hits[0].body);
        if (!asked.confirm || !asked.command.startsWith(`cockpit ${p.domain} `) || !asked.command.includes(p.verb.verb)) problems.push(`${where}: asked ${hits[0].body}`);
      }
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('approved: the command runs, and a recorded write is still on the ledger', async () => {
    const problems: string[] = [];
    for (const p of probesOf(reg)) {
      const { port, hits } = await startStub((hit) => ({ body: SHAPED_BODIES[hit.url.split('?')[0]] ?? GENERIC_BODY }));
      const r = await runCli([...p.argv, '--confirm'], { port });
      const where = `cockpit ${p.argv.join(' ')} --confirm`;
      if (r.code !== 0 && r.code !== 1) problems.push(`${where}: exit ${r.code} ${r.stderr.slice(0, 120)}`);
      if (hits.length < 2 || !isAsk(hits[0].url)) problems.push(`${where}: did not run after the question`);
      if (reg.recorded(p.verb) && !hits.slice(1).some((h) => h.headers['x-cockpit-command'])) problems.push(`${where}: not on the ledger`);
    }
    expect(problems).toEqual([]);
  }, 600_000);

  it('refuses the option where there is no verb to confirm', async () => {
    const { port, hits } = await startStub();
    for (const argv of [['stop'], ['session', 'nonsense'], ['.']]) {
      expect((await runCli([...argv, '--confirm'], { port })).code, argv.join(' ')).toBe(2);
    }
    expect(hits).toEqual([]);
  });

  it('every verb has a known tier, and only reads are `look`', () => {
    const known = reg.TIERS.map(([t]) => t);
    for (const { domain, verb } of probesOf(reg)) {
      expect(known, `${domain} ${verb.verb}`).toContain(reg.tierOf(verb));
      expect(reg.tierOf(verb) === 'look', `${domain} ${verb.verb}`).toBe(!verb.writes);
    }
  });
});
