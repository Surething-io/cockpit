import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTurnParams, type TurnInputs } from './turnParams';
import type { ChatEngine } from './types';
import { supportsIndependentTask } from '../shared/independentTask';

// Contract: a turn is dispatched with every selection the composer shows for its engine,
// whichever path dispatches it (hand send, queued send, mid-run inject that ends up
// starting the next turn). buildTurnParams is the only assembler; the source pin below
// keeps every path on it.

// Record type: adding an engine without declaring what it honours fails to compile.
const HONOURS: Record<ChatEngine, { noHistory: boolean; plan: boolean; effortKey?: string }> = {
  claude: { noHistory: true, plan: true, effortKey: 'claudeEffort' },
  codex: { noHistory: true, plan: false, effortKey: 'codexReasoningEffort' },
  grok: { noHistory: true, plan: false, effortKey: 'grokReasoningEffort' },
  agy: { noHistory: true, plan: true, effortKey: 'agyReasoningEffort' },
  ollama: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
  kimi: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
  deepseek: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
  glm: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
  ark: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
  bailian: { noHistory: true, plan: false, effortKey: 'piThinkingLevel' },
};

const selections = (engine: ChatEngine, noHistory: boolean): TurnInputs => ({
  engine, language: 'en', noHistory,
  ollamaModel: 'm-ollama', engineModel: 'm-api' as TurnInputs['engineModel'], piThinkingLevel: 'high',
  claudeModel: 'opus' as TurnInputs['claudeModel'], claudeEffort: 'high' as TurnInputs['claudeEffort'],
  claudeFastMode: true, claudeThinking: true,
  codexModel: 'm-codex' as TurnInputs['codexModel'], codexReasoningEffort: 'high' as TurnInputs['codexReasoningEffort'],
  grokModel: 'm-grok', grokReasoningEffort: 'high', agyModel: 'm-agy', agyReasoningEffort: 'high',
});

describe('buildTurnParams', () => {
  for (const engine of Object.keys(HONOURS) as ChatEngine[]) {
    for (const noHistory of [false, true]) {
      for (const plan of [false, true]) {
        it(`${engine} noHistory=${noHistory} plan=${plan}`, () => {
          const honours = HONOURS[engine];
          const params = buildTurnParams(selections(engine, noHistory), plan);
          expect(params.language).toBe('en');
          expect(typeof params.model).toBe('string');
          if (honours.effortKey) expect(params[honours.effortKey]).toBe('high');
          expect(params.noHistory === true).toBe(honours.noHistory && noHistory);
          expect(supportsIndependentTask(engine)).toBe(honours.noHistory);
          expect(params.permissionMode === 'plan').toBe(honours.plan && plan);
        });
      }
    }
  }
});

describe('every dispatch path uses buildTurnParams', () => {
  const source = readFileSync(join(__dirname, 'useChatStream.ts'), 'utf8');
  it('send, queue and inject spread turnParams and name no per-engine field themselves', () => {
    const inject = source.slice(source.indexOf('injectChatMessage(engine, {'));
    expect(inject.slice(0, inject.indexOf('})'))).toContain('...turnParams(');
    expect(source).toMatch(/params: turnParams\(/);
    // Per-engine option names may appear only where they are handed to buildTurnParams.
    const handOff = source.slice(source.indexOf('buildTurnParams({'), source.indexOf('}, usePlanMode)'));
    const outside = source.replace(handOff, '');
    for (const key of ['codexReasoningEffort', 'grokReasoningEffort', 'agyReasoningEffort', 'piThinkingLevel', 'claudeEffort'])
      expect(outside.match(new RegExp(`\\b${key}\\b(?!\\?:)`, 'g'))?.length ?? 0, key).toBeLessThanOrEqual(2);
  });
});
