import { describe, expect, it } from 'vitest';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { compactionReserveTokens, fileLists, summaryOutputBudget, summaryPrompt, summaryText } from './piInContextCompaction';

const reply = (content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason'] = 'stop') =>
  ({ role: 'assistant', content, stopReason } as AssistantMessage);

describe('in-context compaction helpers', () => {
  it('sizes the summary from the room left under the window, and declines when too little is left', () => {
    expect(summaryOutputBudget(196608, 172206)).toBe(16384);
    expect(summaryOutputBudget(32768, 20000)).toBe(32768 - 20000 - 1024);
    expect(summaryOutputBudget(32768, 32768 - 1024 - 4095)).toBeUndefined();
    expect(summaryOutputBudget(32768, 40000)).toBeUndefined();
  });

  it('lists read-only and modified files the way Pi does', () => {
    const files = fileLists({ read: new Set(['b.ts', 'a.ts', 'c.ts']), written: new Set(['c.ts']), edited: new Set(['d.ts']) });
    expect(files.readFiles).toEqual(['a.ts', 'b.ts']);
    expect(files.modifiedFiles).toEqual(['c.ts', 'd.ts']);
    expect(files.text).toBe('\n\n<read-files>\na.ts\nb.ts\n</read-files>\n\n<modified-files>\nc.ts\nd.ts\n</modified-files>');
    expect(fileLists({ read: new Set(), written: new Set(), edited: new Set() }).text).toBe('');
  });

  it('takes the text of a completed reply and ignores a trailing tool call', () => {
    expect(summaryText(reply([{ type: 'thinking', thinking: 'x' }, { type: 'text', text: ' ## Goal\n' }]))).toBe('## Goal');
    expect(() => summaryText(reply([{ type: 'text', text: 'partial' }], 'length'))).toThrow('stopReason=length');
    // A model may finish the summary and then reach for its next step: keep the text.
    expect(summaryText(reply([{ type: 'text', text: '## Goal' }, { type: 'toolCall', id: 't', name: 'bash', arguments: {} }], 'toolUse'))).toBe('## Goal');
    expect(() => summaryText(reply([{ type: 'toolCall', id: 't', name: 'bash', arguments: {} }], 'toolUse'))).toThrow('no text');
    expect(() => summaryText(reply([{ type: 'thinking', thinking: 'only' }]))).toThrow('no text');
    expect(() => summaryText(reply([{ type: 'text', text: 'x' }], 'error'))).toThrow('stopReason=error');
  });

  it('asks for a task-agnostic summary sized to the output budget', () => {
    const prompt = summaryPrompt(8000);
    expect(prompt.startsWith('Context limit reached.')).toBe(true);
    expect(prompt).toContain('at most 4000 words');
    for (const section of ['Request and intent', 'User messages', 'Established so far', 'Errors and fixes',
      'Files and artifacts', 'Pending tasks', 'Current work', 'Next step']) expect(prompt).toContain(section);
    expect(prompt).toContain('ran | read | inferred');
    expect(prompt).toContain('carry its items over first');
    expect(prompt).toContain('Do NOT call any tools');
  });

  it('reserves a sixth of the window for compaction, between Pi\'s default and 32768', () => {
    expect(compactionReserveTokens(196608)).toBe(32768);
    expect(compactionReserveTokens(131072)).toBe(21845);
    expect(compactionReserveTokens(98304)).toBe(16384);
    expect(compactionReserveTokens(32768)).toBe(16384);
    expect(compactionReserveTokens(1_000_000)).toBe(32768);
    // The point of the reserve: after a ~7K-token turn lands past the threshold and pi-ai
    // holds back 4096 more, a 196K window still has the full minimum summary budget.
    const window = 196608; const crossed = window - compactionReserveTokens(window) + 7000;
    expect(summaryOutputBudget(window, crossed + 4096)).toBeGreaterThanOrEqual(16384);
  });
});

