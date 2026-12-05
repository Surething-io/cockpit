import { describe, expect, it } from 'vitest';
import { compactToolResults, RESULT_PREVIEW } from './compactToolResults';
import type { ChatMessage } from './transcriptParsers';
import { resultFacts } from '../../../shared/resultFacts';

const { max, head, tail } = RESULT_PREVIEW;

const withResult = (result: unknown, name = 'Bash'): ChatMessage => ({
  id: 'm1', role: 'assistant', content: '', timestamp: '2026-12-05T00:00:00Z',
  toolCalls: [{ id: 't1', name, input: {}, result: result as string, isLoading: false }],
} as ChatMessage);
const tool = (messages: ChatMessage[]) => messages[0].toolCalls![0] as { result?: unknown; resultLength?: number };

// Deterministic text that differs at every position, so "kept the head" can't pass by accident.
const text = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(97 + ((i * 7) % 26))).join('');

describe('compactToolResults', () => {
  it('leaves every result up to the limit untouched, and returns the same array when nothing changed', () => {
    for (const n of [0, 1, max - 1, max]) {
      const messages = [withResult(text(n))];
      const out = compactToolResults(messages);
      expect(out).toBe(messages);
      expect(tool(out).resultLength).toBeUndefined();
    }
  });

  it('keeps both ends of a long text result, so anything anchored at either end still reads the same', () => {
    for (const n of [max + 1, max * 3, 200_000]) {
      const original = `Exit code 2\n${text(n)}\nCommand exited with code 2`;
      const out = tool(compactToolResults([withResult(original)]));
      const preview = out.result as string;
      expect(out.resultLength).toBe(original.length);
      expect(preview.startsWith(original.slice(0, head))).toBe(true);
      expect(preview.endsWith(original.slice(-tail))).toBe(true);
      expect(preview.length).toBeLessThan(head + tail + 200);
      expect(/^Exit code (\d+)/.exec(preview)?.[1]).toBe('2');
      expect(/Command exited with code (\d+)\s*$/.exec(preview)?.[1]).toBe('2');
    }
  });

  it('never cuts a result that is itself a JSON document — consumers parse it whole', () => {
    const answers = JSON.stringify({ answers: { q: text(max * 2) } });
    const out = tool(compactToolResults([withResult(answers, 'AskUserQuestion')]));
    expect(out.result).toBe(answers);
    expect(out.resultLength).toBeUndefined();
  });

  it('empties the large strings inside a structured result (inline images) and keeps its shape', () => {
    const image = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: text(max * 10) } }];
    const out = tool(compactToolResults([withResult(image, 'Read')]));
    const kept = out.result as typeof image;
    expect(out.resultLength).toBe(JSON.stringify(image).length);
    expect(kept[0].type).toBe('image');
    expect(kept[0].source.media_type).toBe('image/png');
    expect(kept[0].source.data).toBe('');
  });

  it('never mutates its input — pages are cut from a parse shared by every reader', () => {
    const big = text(max * 4);
    const image = [{ type: 'image', source: { type: 'base64', data: text(max * 4) } }];
    const messages = [withResult(big), withResult(image, 'Read')];
    const snapshot = JSON.stringify(messages);
    compactToolResults(messages);
    expect(JSON.stringify(messages)).toBe(snapshot);
  });
});

describe('compactToolResults keeps what code derives from a result', () => {
  // Every fact the client reads out of a result must survive the cut, wherever
  // the marker sits in the original — not just where today's markers happen to.
  type Call = { id: string; name: string; input: Record<string, unknown>; result?: string; isError?: boolean; isLoading: boolean };
  const markers = [
    { name: 'Workflow', isError: false, marker: 'Transcript dir: /p/sid/subagents/workflows/wf_run42' },
    { name: 'Bash', isError: true, marker: 'Exit code 7' },
    { name: 'bash', isError: true, marker: 'Command exited with code 9' },
  ];
  const at = { start: (m: string, body: string) => `${m}\n${body}`, middle: (m: string, body: string) => `${body.slice(0, body.length / 2)}\n${m}\n${body.slice(body.length / 2)}`, end: (m: string, body: string) => `${body}\n${m}` };

  for (const { name, isError, marker } of markers) {
    for (const [where, place] of Object.entries(at)) {
      for (const n of [max * 2, max * 20]) {
        it(`${name}: a marker at the ${where} of a ${n}-char result reads the same after the cut`, () => {
          const call: Call = { id: 't1', name, input: {}, isError, isLoading: false, result: place(marker, text(n)) };
          const message = { id: 'm1', role: 'assistant', content: '', timestamp: '', toolCalls: [call] } as unknown as ChatMessage;
          const compacted = compactToolResults([message])[0].toolCalls![0];
          expect((compacted as { resultLength?: number }).resultLength).toBeDefined();
          expect(resultFacts(compacted)).toEqual(resultFacts(call));
        });
      }
    }
  }
});
