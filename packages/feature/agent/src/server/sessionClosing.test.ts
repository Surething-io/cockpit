import { describe, expect, it } from 'vitest';
import { asksUser, closingOf, closingParagraph } from './sessionClosing';

const human = (e: Record<string, unknown>) => e.type === 'user';
const said = (...content: unknown[]) => ({ type: 'assistant', message: { role: 'assistant', content } });
const text = (t: string) => ({ type: 'text', text: t });

describe('session closing', () => {
  it.each([
    ['Done.\n\nShall I commit?', true],
    ['都改好了。\n\n要先做第 1 批吗？', true],
    ['改好了。要继续吗？可以的话我就开始。', true],
    ['Which one?\n\n1. Keep it\n2. Drop it', true],
    ['**Shall I go on?**', true],
    ['Why did it fail? The cache was stale.\n\nFixed and tested.', false],
    ['See https://example.com/a?b=c for details.', false],
    ['Done.\n\n```js\nconst x = a ? b : c\n```', false],
    ['', false],
  ])('%j asks the user: %s', (reply, asks) => {
    expect(asksUser(reply)).toBe(asks);
  });

  it('keeps the question with its list of choices', () => {
    expect(closingParagraph('Done.\n\nWhich one?\n\n- a\n- b')).toBe('Which one?\n- a\n- b');
  });

  it('reads only the last turn, and only a finished one as a question', () => {
    const entries = [{ type: 'user' }, said(text('Shall I?')), { type: 'user' }, said(text('All done.'))];
    expect(closingOf(entries, human, true)).toEqual({ waitingFor: null, ending: 'All done.', found: true });
    expect(closingOf(entries.slice(0, 2), human, true).waitingFor).toBe('reply');
    expect(closingOf(entries.slice(0, 2), human, false)).toEqual({ waitingFor: null, ending: 'Shall I?', found: true });
  });

  it('a presented plan or an asked question waits, even though the turn was cut there', () => {
    const plan = said(text('Here it is.'), { type: 'tool_use', name: 'ExitPlanMode', input: { plan: '# Plan\nStep one' } });
    expect(closingOf([{ type: 'user' }, plan], human, false)).toMatchObject({ waitingFor: 'plan', ending: '# Plan Step one' });
    const ask = said({ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'A or B?' }] } });
    expect(closingOf([{ type: 'user' }, ask], human, false)).toMatchObject({ waitingFor: 'question', ending: 'A or B?' });
    // It went on working afterwards: no longer waiting for that.
    const work = said({ type: 'tool_use', name: 'Bash', input: {} }, text('Done.'));
    expect(closingOf([{ type: 'user' }, ask, work], human, true).waitingFor).toBeNull();
  });

  it('an answered question no longer waits, a plan does until the user writes', () => {
    const ask = said({ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'A or B?' }] } });
    const plan = said({ type: 'tool_use', name: 'ExitPlanMode', input: { plan: 'Step one' } });
    // Not a human turn: the engine's record of the tool call.
    const result = { type: 'tool-result' };
    const after = (...entries: Parameters<typeof closingOf>[0]) => closingOf([{ type: 'user' }, ...entries], human, true).waitingFor;
    expect(after(ask, result)).toBe('question');
    expect(after(ask, result, said(text('Done.')))).toBeNull();
    expect(after(ask, result, said(text('Done. Ship it?')))).toBe('reply');
    expect(after(plan, result)).toBe('plan');
    expect(after(plan, result, said(text('The plan is above.')))).toBe('plan');
    expect(after(plan, result, { type: 'user' }, said(text('Done.')))).toBeNull();
  });

  it('reads codex and pi entries, skips sub-agents, and says when the window is too small', () => {
    const codex = { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Go on?' }] } };
    expect(closingOf([codex], human, true).waitingFor).toBe('reply');
    expect(closingOf([{ type: 'message', message: { role: 'assistant', content: [text('Go on?')] } }], human, true).waitingFor).toBe('reply');
    expect(closingOf([{ ...said(text('Go on?')), isSidechain: true }], human, true)).toEqual({ waitingFor: null, ending: null, found: false });
  });
});
