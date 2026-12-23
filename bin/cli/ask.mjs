/**
 * Asking the user through Cockpit: one card, held open until they answer.
 * Shared by `cockpit ask` and the `--confirm` option (bin/cockpit.mjs).
 */
import { callJson, callerName, serverBase } from './client.mjs';

/** The answer an approved `--confirm` card gives (packages/feature/agent/src/shared/userQuestion.ts). */
const CONFIRMED = 'yes';

/** Resolves to `{ value, outcome }`; `value` is null when declined or expired. */
export async function askUser(body, label) {
  // Outside a run nothing else on this terminal shows that it waits for someone.
  if (!process.env.COCKPIT_RUN_ID) {
    process.stderr.write(`${label}: asked on the Cockpit board as "${callerName()}" (${serverBase()}) — waiting for an answer…\n`);
  }
  const data = await callJson('/api/ask', { method: 'POST', body });
  return { value: typeof data?.value === 'string' ? data.value : null, outcome: data?.outcome ?? 'cancelled' };
}

const quote = (a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** Ask before running `argv`; the card shows it in full. Resolves to `{ ok, outcome }`. */
export async function confirmCommand({ argv, summary, tier, cwd }) {
  const { value, outcome } = await askUser({
    prompt: summary, detail: cwd, confirm: true, tier, command: ['cockpit', ...argv].map(quote).join(' '),
  }, 'cockpit --confirm');
  return { ok: value === CONFIRMED, outcome };
}
