/**
 * cockpit usage — the tokens used on this machine (PDR-0004).
 *
 *   cockpit usage [--days N] [--json]          (the same as `cockpit usage get`)
 */
import { EXIT, callJson, failWith, printJsonDoc } from './cli/client.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--days');
const given = at !== -1 ? args[at + 1] : args.find((a) => a.startsWith('--days='))?.slice('--days='.length);
const words = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '--days');
const DAYS = 7;

function usage(msg) {
  process.stderr.write(`cockpit usage: ${msg}\n  see: cockpit usage --help\n`);
  process.exit(EXIT.USAGE);
}

const n = (x) => (x ?? 0).toLocaleString('en-US');
const table = (rows) => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => `  ${r.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join('  ')}`).join('\n');
};

async function run() {
  if (words.length > 1 || (words.length === 1 && words[0] !== 'get')) usage(`takes no words (got "${words.join(' ')}")`);
  const limit = at === -1 && given === undefined ? DAYS : Number(given);
  if (!Number.isInteger(limit) || limit < 1) usage('--days needs a whole number, 1 or more');
  const data = await callJson('/api/claude-stats').catch((err) => failWith('cockpit usage', err));

  const activity = new Map((data?.dailyActivity ?? []).map((d) => [d.date, d]));
  const tokens = new Map((data?.dailyModelTokens ?? []).map((d) => [d.date, d.tokensByModel]));
  const dates = [...new Set([...activity.keys(), ...tokens.keys()])].sort().reverse();
  const days = dates.slice(0, limit).map((date) => {
    const byModel = tokens.get(date) ?? {};
    const a = activity.get(date);
    return {
      date, tokens: Object.values(byModel).reduce((sum, x) => sum + x, 0), tokensByModel: byModel,
      messages: a?.messageCount ?? 0, sessions: a?.sessionCount ?? 0, toolCalls: a?.toolCallCount ?? 0,
    };
  });
  const models = Object.entries(data?.modelUsage ?? {})
    .map(([model, u]) => ({ model, input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens }))
    .sort((a, b) => b.output - a.output);

  if (args.includes('--json')) {
    printJsonDoc({ scope: 'claude', since: data?.firstSessionDate ?? null, sessions: data?.totalSessions ?? 0, messages: data?.totalMessages ?? 0, models, days, totalDays: dates.length });
  } else if (dates.length || models.length) {
    console.log(`Claude sessions on this machine since ${data.firstSessionDate ?? '?'}: ${n(data.totalSessions)} sessions, ${n(data.totalMessages)} messages`);
    console.log('\nTokens by model, all time');
    console.log(table([['model', 'input', 'output', 'cache read', 'cache write'], ...models.map((m) => [m.model, n(m.input), n(m.output), n(m.cacheRead), n(m.cacheWrite)])]));
    console.log(`\nLast ${days.length} of ${dates.length} active days (UTC)`);
    console.log(table([['date', 'tokens', 'messages', 'sessions', 'tool calls'], ...days.map((d) => [d.date, n(d.tokens), n(d.messages), n(d.sessions), n(d.toolCalls)])]));
  } else process.stderr.write('# no Claude sessions on this machine\n');
  if (!dates.length && !models.length) process.exit(EXIT.EMPTY);
}

export const done = run();
