import { describe, expect, it } from 'vitest';
import { newChatRunConfig, runConfigFromState, runConfigToState } from './mobileRunConfig';

describe('mobileRunConfig', () => {
  it('reads one session out of the persisted maps', () => {
    const state = {
      engines: { a: 'codex', b: 'kimi' },
      codexModels: { a: 'gpt-x' },
      codexReasoningEfforts: { a: 'high' },
      claudeFastModes: { b: true },
    };
    expect(runConfigFromState(state, 'a')).toEqual({ engine: 'codex', codexModel: 'gpt-x', codexReasoningEffort: 'high' });
    expect(runConfigFromState(state, 'missing')).toEqual({});
  });

  it('keeps a false boolean (it is a value, not an absence)', () => {
    expect(runConfigFromState({ claudeThinkings: { a: false } }, 'a')).toEqual({ claudeThinking: false });
  });

  it('writes only the defined fields, keyed by session', () => {
    expect(runConfigToState('s', { engine: 'claude', claudeModel: 'm', claudeEffort: undefined })).toEqual({
      engines: { s: 'claude' },
      claudeModels: { s: 'm' },
    });
  });

  it('round-trips', () => {
    const config = { engine: 'grok' as const, grokModel: 'g', grokReasoningEffort: 'low' };
    expect(runConfigFromState(runConfigToState('x', config), 'x')).toEqual(config);
  });

  it('seeds new chats like the desktop new-tab handlers', () => {
    expect(newChatRunConfig('kimi')).toEqual({ engine: 'kimi', engineModels: { kimi: 'k3' } });
    expect(newChatRunConfig('claude')).toEqual({ engine: 'claude' });
  });
});
