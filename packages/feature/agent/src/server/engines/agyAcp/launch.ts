/**
 * The one place that decides how an `agy` process is started, and the one place that
 * decides which session config a conversation gets. Every caller — a chat turn, a title
 * suggestion, the model list — goes through here, so none can pick its own binary,
 * flags or environment (pinned by launch.test.ts).
 */
import { readFile } from 'node:fs/promises';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { sanitizedSpawnEnv } from '@cockpit/shared-utils';
import { object, type AcpObject } from '../acp/client';

/**
 * What the process is for. Only `run` — a chat turn the user started, in their own
 * project — skips Antigravity's permission prompts (Cockpit has no approval UI for ACP
 * engines). Anything Cockpit starts on its own keeps them.
 */
export type AgyPurpose = 'run' | 'title' | 'models';

export function agyArgs(purpose: AgyPurpose): string[] {
  switch (purpose) {
    case 'run': return ['acp', '--dangerously-skip-permissions'];
    case 'title': return ['acp'];
    case 'models': return ['models'];
  }
}

/** The child environment: sanitized, plus `extra`, minus keys that would switch billing. */
export function agyEnv(extra: Record<string, string | undefined> = {}): ReturnType<typeof sanitizedSpawnEnv> {
  const env = sanitizedSpawnEnv(extra);
  // The subscription sign-in is the point of this engine; ambient keys would switch billing.
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  return env;
}

/** `settings.json#agy.binaryPath`, if set. A missing file means no override. */
export const readAgyBinaryPath = (settingsPath: string): Effect.Effect<string | undefined, FSError> => Effect.tryPromise({
  try: async () => {
    const text = await readFile(settingsPath, 'utf8').catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === 'ENOENT') return '{}';
      throw cause;
    });
    const path = object(object(JSON.parse(text)).agy).binaryPath;
    return typeof path === 'string' && path.trim() ? path.trim() : undefined;
  },
  catch: (cause) => new FSError({ path: settingsPath, op: 'read', cause }),
});

// ── Session config ─────────────────────────────────────────────────────────────

export type AgyConfigCategory = 'model' | 'thought_level' | 'mode';

/**
 * A wanted value. `required` values the user picked explicitly: if the account does not
 * offer them the turn fails with `unsupported` rather than quietly running on something
 * else. Optional ones (a title's cheap level) are applied only when offered.
 */
export interface AgyConfigWant { category: AgyConfigCategory; value: string; required: boolean; unsupported: string }

export type AgyConfigStep =
  | { kind: 'set'; configId: string; value: string }
  | { kind: 'error'; message: string }
  | { kind: 'done'; effective: Partial<Record<AgyConfigCategory, string>> };

const configOptions = (response: AcpObject): AcpObject[] =>
  (Array.isArray(response.configOptions) ? response.configOptions : []).map(object);

/** Options are found by category (ids are agy's to rename); `mode` predates categories. */
const optionFor = (options: AcpObject[], category: AgyConfigCategory): AcpObject | undefined =>
  options.find((entry) => entry.category === category && typeof entry.id === 'string')
  ?? (category === 'mode' ? options.find((entry) => entry.id === 'mode') : undefined);

const offers = (entry: AcpObject | undefined, value: string): boolean =>
  (Array.isArray(entry?.options) ? entry.options : []).some((choice) => object(choice).value === value);

/**
 * The next step towards `wants`, given the options agy reports NOW. Callers feed back the
 * `configOptions` each set returns, because one choice changes the others (a model offers
 * its own levels): a level checked against the options from before the model switch would
 * be applied to a model that may not have it.
 */
export function nextAgyConfigStep(options: AcpObject[], wants: readonly AgyConfigWant[]): AgyConfigStep {
  for (const want of wants) {
    const entry = optionFor(options, want.category);
    if (entry?.currentValue === want.value) continue;
    if (!offers(entry, want.value)) {
      if (want.required) return { kind: 'error', message: want.unsupported };
      continue;
    }
    return { kind: 'set', configId: String(entry!.id), value: want.value };
  }
  const effective: Partial<Record<AgyConfigCategory, string>> = {};
  for (const category of ['model', 'thought_level', 'mode'] as const) {
    const current = optionFor(options, category)?.currentValue;
    if (typeof current === 'string') effective[category] = current;
  }
  return { kind: 'done', effective };
}

/**
 * Drive `wants` to completion over `request`. Bounded: each want is set at most once more
 * than there are wants, so an agent that never reports the value as current cannot loop.
 */
export const applyAgyConfig = <E>(
  opened: AcpObject,
  wants: readonly AgyConfigWant[],
  request: (method: string, params: AcpObject) => Effect.Effect<AcpObject, E>,
  sessionId: string,
  fail: (message: string) => E,
): Effect.Effect<Partial<Record<AgyConfigCategory, string>>, E> => Effect.gen(function* () {
  let options = configOptions(opened);
  const asked = new Set<string>();
  for (;;) {
    const step = nextAgyConfigStep(options, wants);
    if (step.kind === 'done') return step.effective;
    if (step.kind === 'error') return yield* Effect.fail(fail(step.message));
    const key = `${step.configId}=${step.value}`;
    if (asked.has(key)) return yield* Effect.fail(fail(`Antigravity did not apply ${step.configId} "${step.value}".`));
    asked.add(key);
    const response = yield* request('session/set_config_option', { sessionId, configId: step.configId, value: step.value });
    // An agent that returns no options keeps the old ones, with this value now current.
    const next = configOptions(response);
    options = next.length ? next : options.map((entry) => entry.id === step.configId ? { ...entry, currentValue: step.value } : entry);
  }
});
