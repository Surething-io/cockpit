import { describe, expect, it } from 'vitest';
import { scheduleTarget, type ScheduleSource } from './scheduleTarget';

const draft = { cwd: '/work', tabId: 'blank' };

describe('scheduleTarget', () => {
  it.each(['claude', 'codex'] as const)('uses the model shown in a new %s tab before its first turn', (engine) => {
    const target = scheduleTarget({ ...draft, engine }, { engine, model: 'inherited-model' });
    expect(target).toMatchObject({ engine, model: 'inherited-model' });
    expect(target?.sessionId).toBeTruthy();
  });

  it('uses the Claude model shown in a tab with the implicit default engine', () => {
    expect(scheduleTarget(draft, { engine: 'claude', model: 'sonnet' })?.model).toBe('sonnet');
  });

  it('refuses to schedule an unresolved draft on a fallback or another engine’s model', () => {
    const tab: ScheduleSource = { ...draft, engine: 'codex' };
    expect(scheduleTarget(tab)).toBeNull();
    expect(scheduleTarget(tab, { engine: 'claude', model: 'sonnet' })).toBeNull();
  });

  it('keeps an explicit pick and does not use draft defaults for an existing session', () => {
    const seed = { engine: 'codex', model: 'inherited-model' } as const;
    const tab = { ...draft, engine: 'codex', codexModel: 'picked-model' } as const;
    expect(scheduleTarget(tab, seed)?.model).toBe('picked-model');
    expect(scheduleTarget({ ...tab, sessionId: 'existing' }, seed)).toMatchObject({
      sessionId: 'existing', model: 'picked-model',
    });
    const existing = { ...draft, engine: 'codex', sessionId: 'existing' } as const;
    expect(scheduleTarget(existing, seed)).toEqual(scheduleTarget(existing));
  });

  it('leaves models for other engines unchanged', () => {
    expect(scheduleTarget({ ...draft, engine: 'ollama', ollamaModel: 'local-model' })?.model).toBe('local-model');
  });
});
