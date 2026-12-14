// The retained event log is what a (re)connecting client replays from the
// run-snapshot, so its size is what a phone downloads and walks before it can
// show the run at all. Clients replay a delta only for its text, so the log
// must carry exactly that text — merged — and nothing a replay ignores.
import { describe, expect, it } from 'vitest';
import { appendRun, addRunListener, getRunSnapshot, startRun } from './sessionRunHub';

const delta = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', index: 0, delta },
  parent_tool_use_id: null,
  ...extra,
});
const text = (t: string, extra?: Record<string, unknown>) => delta({ type: 'text_delta', text: t }, extra);
const replayedText = (events: unknown[]) => events
  .map((e) => (e as { event?: { delta?: { type?: string; text?: string } } }).event?.delta)
  .filter((d) => d?.type === 'text_delta')
  .map((d) => d!.text)
  .join('');

describe('run-snapshot retention', () => {
  it('merges consecutive text deltas and drops deltas no replay reads, live delivery unchanged', () => {
    startRun('RETAIN', '/cwd');
    const live: unknown[] = [];
    const off = addRunListener('RETAIN', (ev) => live.push(ev.message));
    const sent = [
      delta({ type: 'thinking_delta', thinking: 'hmm' }),
      text('Hel'), text('lo'),
      delta({ type: 'signature_delta', signature: 'sig' }),
      text(' world'),
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      delta({ type: 'input_json_delta', partial_json: '{"a":' }),
      { ...text('Next'), event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Next' } } },
    ];
    for (const m of sent) appendRun('RETAIN', m);
    off();

    // Live subscribers still see every frame, untouched.
    expect(live).toEqual(sent);

    const events = getRunSnapshot('RETAIN')!.events;
    expect(replayedText(events)).toBe('Hello worldNext');
    // One delta per uninterrupted text run, split where the block changes.
    const deltas = events.filter((e) => (e as { event?: { type?: string } }).event?.type === 'content_block_delta');
    expect(deltas.map((d) => (d as { event: { index: number; delta: { text: string } } }).event))
      .toEqual([
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello world' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Next' } },
      ]);
    // The merged event is a copy: the frame live subscribers got was not mutated.
    expect((sent[1] as unknown as { event: { delta: { text: string } } }).event.delta.text).toBe('Hel');
  });

  it('never merges across subagents or across a non-delta event', () => {
    startRun('RETAIN-2', '/cwd');
    appendRun('RETAIN-2', text('main '));
    appendRun('RETAIN-2', text('sub', { parent_tool_use_id: 'tool-1' }));
    appendRun('RETAIN-2', text('more'));
    appendRun('RETAIN-2', { type: 'assistant', message: { content: [] } });
    appendRun('RETAIN-2', text('after'));
    const events = getRunSnapshot('RETAIN-2')!.events;
    expect(events.map((e) => {
      const x = e as { type: string; parent_tool_use_id?: string | null; event?: { delta?: { text?: string } } };
      return x.event?.delta?.text ?? x.type;
    })).toEqual(['main ', 'sub', 'more', 'assistant', 'after']);
  });
});
