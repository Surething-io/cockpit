import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import type { AcpObject } from '../acp/client';
import { agyArgs, agyEnv, applyAgyConfig, nextAgyConfigStep, type AgyConfigWant, type AgyPurpose } from './launch';

// Contract 1: how agy is started is decided only here. Only a user's chat turn skips
// permission prompts; no purpose inherits ambient Google keys.
describe('agy launch', () => {
  const purposes: Record<AgyPurpose, boolean> = { run: true, title: false, models: false };
  for (const [purpose, skips] of Object.entries(purposes) as [AgyPurpose, boolean][]) {
    it(`${purpose} ${skips ? 'skips' : 'keeps'} permission prompts`, () => {
      expect(agyArgs(purpose).includes('--dangerously-skip-permissions')).toBe(skips);
    });
  }

  it('strips Google keys from every child environment', () => {
    const saved = { g: process.env.GEMINI_API_KEY, o: process.env.GOOGLE_API_KEY };
    process.env.GEMINI_API_KEY = 'x';
    process.env.GOOGLE_API_KEY = 'y';
    try {
      const env = agyEnv({ EXTRA: '1' });
      expect(env.GEMINI_API_KEY).toBeUndefined();
      expect(env.GOOGLE_API_KEY).toBeUndefined();
      expect(env.EXTRA).toBe('1');
    } finally {
      if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
      if (saved.o === undefined) delete process.env.GOOGLE_API_KEY; else process.env.GOOGLE_API_KEY = saved.o;
    }
  });

  it('no other source spells out the flags, the key stripping, or an untyped client', () => {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'packages/feature/agent/src'], { encoding: 'utf8' })
      .split('\n').filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith('agyAcp/launch.ts'));
    const offenders = files.filter((file) => {
      const text = readFileSync(file, 'utf8');
      return text.includes('--dangerously-skip-permissions') || /delete env\.(GEMINI|GOOGLE)_API_KEY/.test(text)
        || (/new AgyAcpClient\(/.test(text) && !/new AgyAcpClient\(\{\s*\n?\s*purpose:/.test(text));
    });
    expect(offenders).toEqual([]);
  });
});

// Contract 2: session config is applied by category against the options agy reports after
// each set; a required value the account does not offer is an error, never a silent skip.
const select = (category: string, currentValue: string, values: string[]): AcpObject =>
  ({ id: `id-${category}`, category, currentValue, options: values.map((value) => ({ value })) });
const MODELS = ['m1', 'm2'];
const LEVELS: Record<string, string[]> = { m1: ['low', 'high'], m2: ['low', 'xhigh'] };

/** An agent whose levels depend on the model, like agy's. */
function fakeAgent(start: { model: string; thought_level: string; mode: string }) {
  const state = { ...start };
  const options = () => [select('model', state.model, MODELS), select('thought_level', state.thought_level, LEVELS[state.model]!),
    select('mode', state.mode, ['default', 'plan'])];
  const calls: string[] = [];
  const request = (_method: string, params: AcpObject) => Effect.sync(() => {
    const category = String(params.configId).replace(/^id-/, '') as keyof typeof state;
    calls.push(`${category}=${String(params.value)}`);
    state[category] = String(params.value);
    if (category === 'model' && !LEVELS[state.model]!.includes(state.thought_level)) state.thought_level = 'low';
    return { configOptions: options() } as AcpObject;
  });
  return { opened: { configOptions: options() } as AcpObject, request, calls, state };
}

describe('applyAgyConfig', () => {
  const want = (category: AgyConfigWant['category'], value: string, required = true): AgyConfigWant =>
    ({ category, value, required, unsupported: `no ${category} ${value}` });

  for (const startModel of MODELS) for (const model of [undefined, ...MODELS]) for (const level of [undefined, 'low', 'high', 'xhigh']) for (const plan of [false, true]) {
    it(`start ${startModel} → model ${model ?? '-'} level ${level ?? '-'} plan ${plan}`, async () => {
      const agent = fakeAgent({ model: startModel, thought_level: 'low', mode: 'default' });
      const wants = [
        ...(model ? [want('model', model)] : []), ...(level ? [want('thought_level', level)] : []), ...(plan ? [want('mode', 'plan')] : []),
      ];
      const effectiveModel = model ?? startModel;
      const result = await Effect.runPromise(Effect.either(applyAgyConfig(agent.opened, wants, agent.request, 's', (message) => message)));
      if (level && !LEVELS[effectiveModel]!.includes(level)) {
        // Judged against the levels of the model the turn will actually run on.
        expect(result).toEqual(expect.objectContaining({ _tag: 'Left', left: `no thought_level ${level}` }));
        return;
      }
      expect(result._tag).toBe('Right');
      const effective = (result as { right: Record<string, string> }).right;
      expect(effective).toEqual({ model: effectiveModel, thought_level: level ?? agent.state.thought_level, mode: plan ? 'plan' : 'default' });
      expect(agent.state).toEqual({ model: effectiveModel, thought_level: effective.thought_level, mode: effective.mode });
    });
  }

  it('skips an optional value the account lacks', () => {
    const options = [select('thought_level', 'high', ['high'])];
    expect(nextAgyConfigStep(options, [want('thought_level', 'low', false)])).toEqual({ kind: 'done', effective: { thought_level: 'high' } });
  });

  it('fails instead of looping when the agent never applies a value', async () => {
    const opened = { configOptions: [select('model', 'm1', MODELS)] } as AcpObject;
    const stubborn = () => Effect.succeed(opened);
    const result = await Effect.runPromise(Effect.either(applyAgyConfig(opened, [want('model', 'm2')], stubborn, 's', (m) => m)));
    expect(result).toEqual(expect.objectContaining({ _tag: 'Left' }));
  });
});
