import { describe, expect, it } from 'vitest';
import { parseComposerCommand, toQueuedForm, type ComposerCommand } from './composerCommand';

// Contract D: a message means the same thing sent now or queued — or it is refused.
// One sample per command kind; the record type makes a new kind without a sample a
// compile error, so the table cannot fall behind the parser.
const SAMPLES: Record<ComposerCommand['kind'], string> = {
  'plan-on': '/plan',
  'plan-off': '/plan off',
  'plan-task': '/plan refactor the parser',
  text: 'just a message',
};

describe('composer commands, sent now or queued', () => {
  it('parses every kind from its sample', () => {
    for (const [kind, sample] of Object.entries(SAMPLES)) {
      expect(parseComposerCommand(sample, true).kind).toBe(kind);
    }
  });

  it('a queued form either sends what a send now sends, or is refused', () => {
    for (const sample of Object.values(SAMPLES)) {
      const command = parseComposerCommand(sample, true);
      const queued = toQueuedForm(command);
      if (!queued.ok) {
        // Refused only for what has no message of its own.
        expect(['plan-on', 'plan-off']).toContain(command.kind);
        continue;
      }
      // Sending now: plan-task sends its task in plan mode; text sends itself.
      const sentNow = command.kind === 'plan-task' ? { text: command.task, planMode: true } : { text: sample };
      expect({ text: queued.text, planMode: queued.planMode ?? false }).toEqual({ text: sentNow.text, planMode: sentNow.planMode ?? false });
    }
  });

  it('/plan is plain text off the claude engine', () => {
    expect(parseComposerCommand('/plan x', false)).toEqual({ kind: 'text', text: '/plan x' });
  });

  it('sends a line starting with ! as text and never runs it', () => {
    for (const text of ['!git status', '![chart](https://example.com/a.png)\nwhat is this?']) {
      expect(parseComposerCommand(text, true)).toEqual({ kind: 'text', text });
    }
  });
});
