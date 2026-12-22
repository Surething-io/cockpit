/**
 * Constraint: CliLinksOpenAsPrinted (invariant, L3) — PDR-0004.
 *
 * Every link a command prints — a receipt's `link`, each session search hit's,
 * the board link after a write, in plain output or `--json` — opens as printed:
 * the server answers with root-relative links (`/project?cwd=…`, it cannot know
 * which host the caller reached it by) and the CLI makes every one of them
 * absolute where responses enter it (bin/cli/client.mjs), not per command.
 *
 * Why: the dispatcher made the top-level `link` absolute, but a link a module
 * printed itself — `session delegate`'s receipt, every `session search --long`
 * hit — went out as `/project?cwd=…`. /ss and /dl tell the agent to hand that
 * link to the user verbatim, and a bare path is not something anyone can open.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GENERIC_BODY, PROBE_LINK, SHAPED_BODIES, cleanupAll, loadRegistry, probesOf, runCli, startStub, type Registry,
} from './cliHarness';

const RELATIVE = '/__probe_link__';

/** The usual answers, with every link root-relative and one search hit that carries one. */
function relativeBody(url: string): unknown {
  const path = url.split('?')[0];
  const body = structuredClone((SHAPED_BODIES[path] ?? GENERIC_BODY) as Record<string, unknown>);
  if (path === '/api/sessions/search') {
    Object.assign(body, {
      terms: ['probe'], corpus: {}, total: 1, offset: 0, truncated: false,
      results: [{ sessionId: 's-1', updatedAt: 0, engine: 'claude', title: 'probe', cwd: '/tmp', snippets: ['probe'], link: PROBE_LINK }],
    });
  }
  return JSON.parse(JSON.stringify(body).split(PROBE_LINK).join(RELATIVE));
}

let reg: Registry;
let port: number;
beforeAll(async () => {
  reg = await loadRegistry();
  port = (await startStub((hit) => ({ body: relativeBody(hit.url) }))).port;
});
afterAll(cleanupAll);

describe('CliLinksOpenAsPrinted', () => {
  it('no command prints a root-relative link, plain or --json', async () => {
    const problems: string[] = [];
    let printed = 0;
    for (const p of probesOf(reg)) {
      for (const argv of [[...p.argv, '--long'].filter((w) => p.verb.verb === 'search' && p.domain === 'session' || w !== '--long'), [...p.argv, '--json']]) {
        const r = await runCli(argv, { port });
        const out = `${r.stdout}\n${r.stderr}`;
        const bare = out.split(RELATIVE).length - 1;
        const opened = out.split(`localhost:${port}${RELATIVE}`).length - 1;
        printed += opened;
        if (bare > opened) problems.push(`cockpit ${argv.join(' ')}: prints ${RELATIVE} without its origin`);
      }
    }
    expect(problems).toEqual([]);
    expect(printed).toBeGreaterThan(5);
  }, 300_000);
});
