/**
 * cockpit model — the models each engine offers here (PDR-0004).
 *
 *   cockpit model list [--engine E] [--json]
 */
import { EXIT, callJson, failWith } from './cli/client.mjs';
import { countBy, emitList, oneLine } from './cli/list.mjs';
import { domainHelp } from './cli/help.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const at = args.indexOf('--engine');
const engine = at !== -1 ? args[at + 1] : args.find((a) => a.startsWith('--engine='))?.slice('--engine='.length);
const [verb] = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '--engine');

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    process.stdout.write(`${domainHelp('model')}\n`);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (verb !== 'list' || (at !== -1 && !engine)) {
    process.stderr.write(`cockpit model: ${verb !== 'list' ? `unknown verb "${verb}"` : '--engine needs a value'}\n  see: cockpit model --help\n`);
    process.exit(EXIT.USAGE);
  }
  const data = await callJson('/api/models', { query: { engine } }).catch((err) => failWith('cockpit model', err));
  const engines = data?.engines ?? [];
  const rows = engines.flatMap((e) => e.models.map((m) => ({ engine: e.engine, ...m })));
  const unavailable = engines.filter((e) => e.error).map((e) => ({ engine: e.engine, reason: e.error }));
  const listed = emitList({
    key: 'models', items: rows, noun: 'model', json, doc: { unavailable },
    breakdown: countBy(rows, (m) => m.engine),
    line: (m) => `${m.engine.padEnd(8)}  ${m.id}${m.label && m.label !== m.id ? `  ${m.label}` : ''}${m.contextTokens ? `  ${Math.round(m.contextTokens / 1000)}k context` : ''}`,
  });
  // An engine that could not answer is not one without models.
  if (!json) for (const u of unavailable) process.stderr.write(`${u.engine}: not listed — ${oneLine(u.reason)}\n`);
  if (!listed) process.exit(EXIT.EMPTY);
}

export const done = run();
