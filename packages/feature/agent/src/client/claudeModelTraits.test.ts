import { describe, expect, it } from 'vitest';
import { CLAUDE_MODELS, GENERIC_CLAUDE_EFFORTS } from '../shared/agentModels';
import { claudeEffortOptions, resolveClaudeEffortForModel } from './AgentModelTraitsPicker';

const ids = (model: string) => claudeEffortOptions(model).map((option) => option.id);

describe('Claude model efforts', () => {
  it.each(['opus', 'sonnet', 'opusplan', 'some-gateway-model'])('offers efforts for an alias the catalogue does not know', (model) => {
    expect(ids(model)).toEqual(GENERIC_CLAUDE_EFFORTS);
    expect(ids(model)).toContain(resolveClaudeEffortForModel(model, undefined));
    expect(resolveClaudeEffortForModel(model, 'low')).toBe('low');
  });

  it('treats a context-window or date suffix as the model itself', () => {
    for (const { id, effort = [] } of CLAUDE_MODELS) {
      for (const name of [id, `${id}[1m]`, `${id}-20260101`, `${id}-20260101[1m]`]) {
        expect(ids(name)).toEqual(effort);
        expect(resolveClaudeEffortForModel(name, undefined)).toBe(resolveClaudeEffortForModel(id, undefined));
      }
    }
  });
});
