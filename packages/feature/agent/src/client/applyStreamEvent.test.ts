// Regression net for the engine-agnostic stream reducer (#10). Run with `npm test`
// (vitest) or `npx vitest run <this file>`.
import { describe, it, expect } from 'vitest';
import { applyStreamEvent, isSubagentFrame, settleRunningTasks, type StreamEvent } from './applyStreamEvent';
import { removeRecoveryTurns } from '../shared/recoveryCopy';
import { deriveContent } from '../shared/assistantText';
import type { ChatMessage } from './types';

const ID = 'asst-1';
const seed = (): ChatMessage[] => [{ id: ID, role: 'assistant', content: '', isStreaming: true }];
const reduce = (msgs: ChatMessage[], evs: StreamEvent[], engine?: string) =>
  evs.reduce((acc, ev) => applyStreamEvent(acc, ev, { engine, assistantId: ID }), msgs);

const delta = (text: string): StreamEvent => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
});

describe('applyStreamEvent (#10 engine-agnostic reducer)', () => {
  it('claude deltas accumulate into the assistant bubble', () => {
    const out = reduce(seed(), [delta('Hel'), delta('lo'), delta(' world')]);
    expect(out[0].content).toBe('Hello world');
  });

  it('claude complete-text assistant is skipped (deltas own text; no dup)', () => {
    const out = reduce(seed(), [
      delta('Hi'),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } },
    ]);
    expect(out[0].content).toBe('Hi');
  });

  it('codex/kimi/ollama complete-text assistant is rendered (no deltas for them)', () => {
    const out = reduce(seed(), [{ type: 'assistant', message: { content: [{ type: 'text', text: 'from codex' }] } }], 'codex');
    expect(out[0].content).toBe('from codex');
  });

  it('synthetic message text is read regardless of engine', () => {
    const out = reduce(seed(), [
      { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: '/x unavailable' }] } },
    ]);
    expect(out[0].content).toBe('/x unavailable');
  });

  it('tool_use deduped by id + tool_result merged', () => {
    const out = reduce(seed(), [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { p: 'x' } }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { p: 'x' } }] } }, // dup
      { type: 'user', message: { content: [{ tool_use_id: 't1', content: 'data' }] } },
    ]);
    expect(out[0].toolCalls?.length).toBe(1);
    expect(out[0].toolCalls?.[0].name).toBe('Read');
    expect(out[0].toolCalls?.[0].result).toBe('data');
    expect(out[0].toolCalls?.[0].isLoading).toBe(false);
  });

  it('result finalize: clears isStreaming + toolCall isLoading', () => {
    const out = reduce(seed(), [
      delta('done'),
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read' }] } },
      { type: 'result' },
    ]);
    expect(out[0].isStreaming).toBe(false);
    expect(out[0].toolCalls?.[0].isLoading).toBe(false);
  });

  it('result.result fills an empty bubble (trimmed)', () => {
    const out = reduce(seed(), [{ type: 'result', result: '  error text  ' }]);
    expect(out[0].content).toBe('error text');
  });

  it('result does NOT overwrite existing content', () => {
    const out = reduce(seed(), [delta('real'), { type: 'result', result: 'fallback' }]);
    expect(out[0].content).toBe('real');
  });

  it('events are scoped to assistantId — other messages untouched', () => {
    const msgs: ChatMessage[] = [{ id: 'user-1', role: 'user', content: 'q' }, ...seed()];
    const out = reduce(msgs, [delta('x')]);
    expect(out[0].content).toBe('q');
    expect(out[1].content).toBe('x');
  });

  // #paragraph-break: two narration segments separated by a tool_use must render
  // as separate paragraphs (blank line), not glue into `**a****b**`. Must match
  // the history parsers byte-for-byte so a page refresh does not reflow the turn.
  const toolUse = (id: string): StreamEvent => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Read', input: {} }] },
  });

  it('text segments separated by a tool_use break into paragraphs', () => {
    const out = reduce(seed(), [delta('**1/5**'), toolUse('t1'), delta('**2/5**'), toolUse('t2'), delta('**3/5**')]);
    expect(out[0].content).toBe('**1/5**\n\n**2/5**\n\n**3/5**');
  });

  it('consecutive deltas within one segment glue (no spurious break)', () => {
    const out = reduce(seed(), [toolUse('t1'), delta('Now '), delta('insert '), delta('the fn')]);
    // first delta after the tool breaks off the (empty) prior content → no leading blank line;
    // the rest of the same block glue verbatim.
    expect(out[0].content).toBe('Now insert the fn');
  });

  it('adjacent text with NO tool between stays glued (matches live streaming)', () => {
    const out = reduce(seed(), [delta('a'), delta('b')]);
    expect(out[0].content).toBe('ab');
  });

  it('codex complete-text segments separated by a tool_use also break', () => {
    const out = reduce(
      seed(),
      [
        { type: 'assistant', message: { content: [{ type: 'text', text: 'step one' }] } },
        toolUse('t1'),
        { type: 'assistant', message: { content: [{ type: 'text', text: 'step two' }] } },
      ],
      'codex'
    );
    expect(out[0].content).toBe('step one\n\nstep two');
  });

  it('codex: a finished message closes its segment, the next one starts a paragraph', () => {
    const stop: StreamEvent = { type: 'stream_event', event: { type: 'content_block_stop' } };
    const closed = reduce(seed(), [delta('see [x](/project?a=1)'), stop], 'codex');
    // Closed even with no tool after it — the bubble renders it as markdown, not a raw tail.
    expect(closed[0].pendingTextBreak).toBe(true);
    const out = reduce(closed, [delta('still running')], 'codex');
    expect(out[0].content).toBe('see [x](/project?a=1)\n\nstill running');
    expect(out[0].parts).toEqual([{ type: 'text', text: 'see [x](/project?a=1)' }, { type: 'text', text: 'still running' }]);
  });

  it('claude: content_block_stop does not split text (its history joins blocks verbatim)', () => {
    const stop: StreamEvent = { type: 'stream_event', event: { type: 'content_block_stop' } };
    const out = reduce(seed(), [delta('a'), stop, delta('b')]);
    expect(out[0].content).toBe('ab');
  });

  // Frames the SDK forwards from a NESTED run (`parent_tool_use_id` = the spawning
  // Agent/Task tool_use). They are absent from the parent transcript on disk, so counting
  // them live breaks live/reload parity — and, because every tool_use flips
  // pendingTextBreak, a background subagent ticking while the parent narrates used to chop
  // that narration into a new part per tick (arbitrary mid-word line breaks + markdown
  // parsed per fragment).
  describe('subagent frames are not this turn', () => {
    const subToolUse = (id: string): StreamEvent => ({
      ...toolUse(id),
      parent_tool_use_id: 'parent-agent-1',
    });

    it('a subagent tool_use adds no tool call to the parent bubble', () => {
      const out = reduce(seed(), [toolUse('t1'), subToolUse('sub-1'), subToolUse('sub-2')]);
      expect(out[0].toolCalls?.map((tc) => tc.id)).toEqual(['t1']);
    });

    it('a subagent tick mid-narration does NOT split the parent text (the reported bug)', () => {
      const out = reduce(seed(), [
        delta('四路已经在'),
        subToolUse('sub-1'),
        delta('跑: **一手**'),
        subToolUse('sub-2'),
        delta('还是二手'),
      ]);
      expect(out[0].content).toBe('四路已经在跑: **一手**还是二手');
      expect(out[0].parts).toEqual([{ type: 'text', text: '四路已经在跑: **一手**还是二手' }]);
    });

    it('subagent text (forwardSubagentText) never lands in the parent bubble', () => {
      const out = reduce(
        seed(),
        [
          { type: 'assistant', message: { content: [{ type: 'text', text: 'mine' }] } },
          { type: 'assistant', parent_tool_use_id: 'parent-agent-1', message: { content: [{ type: 'text', text: 'theirs' }] } },
        ],
        'codex'
      );
      expect(out[0].content).toBe('mine');
    });

    it('a subagent tool_result does not resolve the parent spawning call', () => {
      const out = reduce(seed(), [
        toolUse('t1'),
        { type: 'user', parent_tool_use_id: 'parent-agent-1', message: { content: [{ tool_use_id: 't1', content: 'leaked' }] } },
      ]);
      expect(out[0].toolCalls?.[0].result).toBeUndefined();
      expect(out[0].toolCalls?.[0].isLoading).toBe(true);
    });

    it('parent frames (null / absent parent_tool_use_id) are unaffected', () => {
      expect(isSubagentFrame({})).toBe(false);
      expect(isSubagentFrame({ parent_tool_use_id: null })).toBe(false);
      expect(isSubagentFrame({ parent_tool_use_id: 'toolu_1' })).toBe(true);
    });
  });

  // system/task_* — the spawned work's OWN lifecycle, joined to the launching call by
  // `tool_use_id`. Separate from `isLoading` because a backgrounded launch resolves its tool
  // call in ~30ms and then runs for minutes (shared/subagentTask.ts).
  describe('spawned background tasks', () => {
    const agentCall = (id: string): StreamEvent => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name: 'Agent', input: {} }] },
    });
    const taskEv = (subtype: string, extra: Partial<StreamEvent>): StreamEvent => ({
      type: 'system',
      subtype,
      task_id: 'a1',
      tool_use_id: 't1',
      ...extra,
    });
    const task = (m: ChatMessage) => m.toolCalls?.[0].task;

    it('task_started marks the launching call running WITHOUT touching isLoading', () => {
      const out = reduce(seed(), [
        agentCall('t1'),
        { type: 'user', message: { content: [{ tool_use_id: 't1', content: 'Async agent launched' }] } },
        taskEv('task_started', {}),
      ]);
      // The tool call itself is settled — the launch receipt came back — but the task is not.
      expect(out[0].toolCalls?.[0].isLoading).toBe(false);
      expect(out[0].toolCalls?.[0].result).toBe('Async agent launched');
      expect(task(out[0])).toEqual({ status: 'running', id: 'a1' });
    });

    it('task_progress carries what the agent is doing right now', () => {
      const out = reduce(seed(), [
        agentCall('t1'),
        taskEv('task_started', {}),
        taskEv('task_progress', { last_tool_name: 'WebFetch', usage: { tool_uses: 37, duration_ms: 9000 } }),
      ]);
      expect(task(out[0])).toMatchObject({ status: 'running', lastToolName: 'WebFetch', toolUses: 37, durationMs: 9000 });
    });

    it('task_notification settles it, and a failure is not laundered into completed', () => {
      const done = reduce(seed(), [agentCall('t1'), taskEv('task_started', {}), taskEv('task_notification', { status: 'completed' })]);
      expect(task(done[0])?.status).toBe('completed');
      const failed = reduce(seed(), [agentCall('t1'), taskEv('task_started', {}), taskEv('task_notification', { status: 'failed' })]);
      expect(task(failed[0])?.status).toBe('failed');
    });

    it('lands on the launching bubble even after the turn moved on', () => {
      // The real background case: the agent reports back long after its launch turn ended, by
      // which point live events are filling a DIFFERENT bubble. Keying on tool_use_id is what
      // makes that work — scoping to `assistantId` would drop it on the floor.
      const msgs: ChatMessage[] = [
        { id: ID, role: 'assistant', content: 'launched', toolCalls: [{ id: 't1', name: 'Agent', input: {}, isLoading: false }] },
        { id: 'asst-2', role: 'assistant', content: '', isStreaming: true },
      ];
      const out = applyStreamEvent(msgs, taskEv('task_notification', { status: 'completed' }), { assistantId: 'asst-2' });
      expect(out[0].toolCalls?.[0].task?.status).toBe('completed');
      expect(out[1].toolCalls).toBeUndefined();
    });

    it('a task with no matching call (nested subagent work) changes nothing, by identity', () => {
      const msgs = reduce(seed(), [agentCall('t1')]);
      const out = applyStreamEvent(msgs, taskEv('task_progress', { tool_use_id: 'nested-9' }), { assistantId: ID });
      expect(out).toBe(msgs);
    });

    it('ambient housekeeping tasks are ignored', () => {
      const out = reduce(seed(), [agentCall('t1'), taskEv('task_started', { ambient: true })]);
      expect(task(out[0])).toBeUndefined();
    });

    // A stale `running` is how a dead task comes back to life. sdkLoop keeps the CLI process
    // resident until every task reports, so a run that ENDS with one still running was stopped
    // or crashed — the task died with it. Cleared here rather than qualified at render time
    // with "is any run active", which is true again on the user's next unrelated message.
    it('a run that ends with a task still running settles it to unknown', () => {
      const live = reduce(seed(), [agentCall('t1'), taskEv('task_started', {})]);
      expect(task(live[0])?.status).toBe('running');
      const settled = settleRunningTasks(live);
      expect(task(settled[0])).toEqual({ status: 'unknown', id: 'a1' });
    });

    it('settling preserves terminal outcomes and array identity when there is nothing to settle', () => {
      const done = reduce(seed(), [agentCall('t1'), taskEv('task_started', {}), taskEv('task_notification', { status: 'failed' })]);
      const settled = settleRunningTasks(done);
      expect(settled).toBe(done); // no running task ⇒ same reference, no re-render
      expect(task(settled[0])?.status).toBe('failed');
    });

    it('a later unrelated run cannot revive a settled task', () => {
      // The adversarial cross-run timeline: run A leaves a stale task, run B starts. Nothing
      // run B emits mentions t1, so t1 must stay settled — no session-wide flag can flip it.
      const stale = settleRunningTasks(reduce(seed(), [agentCall('t1'), taskEv('task_started', {})]));
      const afterRunB = reduce(stale, [
        { type: 'system', subtype: 'init' },
        agentCall('t2'),
        { type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 't2' },
        { type: 'result' },
      ]);
      expect(task(afterRunB[0])?.status).toBe('unknown');
      expect(afterRunB[0].toolCalls?.find((tc) => tc.id === 't2')?.task?.status).toBe('running');
    });
  });


  // #parts: the ordered text/tool skeleton the renderer needs to tell a mid-turn
  // narration segment from the turn's answer. It is built alongside `content`;
  // these tests pin BOTH the ordering and the fact that it stays a lossless
  // re-description of the same string (deriveContent === content).
  describe('#parts ordered skeleton', () => {
    const kinds = (m: ChatMessage) => (m.parts || []).map((p) => (p.type === 'text' ? `t:${p.text}` : `x:${p.id}`));

    it('interleaves text and tool parts in emission order', () => {
      const out = reduce(seed(), [delta('one'), toolUse('t1'), delta('two'), toolUse('t2'), delta('three')]);
      expect(kinds(out[0])).toEqual(['t:one', 'x:t1', 't:two', 'x:t2', 't:three']);
    });

    it('adjacent deltas with no tool between them stay ONE part', () => {
      const out = reduce(seed(), [delta('a'), delta('b'), delta('c')]);
      expect(kinds(out[0])).toEqual(['t:abc']);
    });

    it('a re-delivered tool_use adds no part (would forge a segment boundary)', () => {
      const out = reduce(seed(), [delta('a'), toolUse('t1'), toolUse('t1'), delta('b')]);
      expect(kinds(out[0])).toEqual(['t:a', 'x:t1', 't:b']);
    });

    it('the error banner is its own part, never folded into the narration', () => {
      const out = reduce(seed(), [delta('working'), { type: 'error', error: 'boom' }]);
      expect(kinds(out[0])).toEqual(['t:working', 't:⚠️ boom']);
    });

    it('result-filled fallback content produces a part too', () => {
      const out = reduce(seed(), [{ type: 'result', result: ' fallback ' }]);
      expect(kinds(out[0])).toEqual(['t:fallback']);
    });

    // The contract that lets step 2 drop `content` from the render path without
    // changing a pixel: parts carry everything the joined string carried.
    it('deriveContent(parts) reproduces content byte for byte', () => {
      const cases: StreamEvent[][] = [
        [delta('**1/5**'), toolUse('t1'), delta('**2/5**'), toolUse('t2'), delta('**3/5**')],
        [toolUse('t1'), delta('Now '), delta('insert '), delta('the fn')],
        [delta('a'), delta('b')],
        [delta('trailing\n\n'), toolUse('t1'), delta('after')],
        [delta('text'), toolUse('t1'), { type: 'error', error: 'boom' }],
        [delta('x'), toolUse('t1'), { type: 'result', result: 'ignored' }],
      ];
      for (const evs of cases) {
        const out = reduce(seed(), evs);
        expect(deriveContent(out[0].parts)).toBe(out[0].content);
      }
    });

    // Guards the repo's memo convention: MessageBubble hangs ~40 useMemo/useCallback
    // on [message.toolCalls]. If a text delta ever re-created that array, every tool
    // card would re-render on every token.
    it('a text delta leaves the toolCalls array identity untouched', () => {
      const withTool = reduce(seed(), [toolUse('t1')]);
      const before = withTool[0].toolCalls;
      const after = reduce(withTool, [delta('a'), delta('b')]);
      expect(after[0].toolCalls).toBe(before);
    });
  });
});


it('keeps incomplete input errors beside their input through repeated settlement and deletion', () => {
  const image = { type: 'base64' as const, media_type: 'image/png' as const, data: 'image' };
  const messages: ChatMessage[] = [
    { id: 'a', role: 'user', content: 'Same text', liveInputId: 'a', sourceId: 'native-a' },
    { id: 'answer-a', role: 'assistant', content: 'Partial output', liveInputId: 'a' },
    { id: 'b', role: 'user', content: 'Same text', liveInputId: 'b', images: [image] },
  ];
  const event: StreamEvent = { type: 'error', error: 'Input cancelled', undeliveredInputs: [
    { inputId: 'a', text: 'Same text' }, { inputId: 'b', text: 'Same text', images: [image] },
  ] };
  const once = reduce(messages, [event]);
  expect(reduce(once, [event])).toEqual(once);
  expect(once.find(row => row.id === 'answer-a')?.content).toBe('Partial output');
  const remaining = removeRecoveryTurns(once, { sourceIds: ['native-a'], taskIds: [] });
  expect(remaining.map(row => row.liveInputId)).toEqual(['b', 'b']);
  expect(remaining[0].images).toEqual([image]);
  expect(remaining[1].streamError).toBe('Input cancelled');
});

it('reuses a consumed input after another init without retaining an orphan placeholder', () => {
  const messages: ChatMessage[] = [
    { id: 'a', role: 'user', content: 'Input', liveInputId: 'a' },
    { id: ID, role: 'assistant', content: 'Earlier output', liveInputId: 'a' },
    { id: 'retry-placeholder', role: 'assistant', content: '', isStreaming: true },
  ];
  const bound = reduce(messages, [{ type: 'system', subtype: 'input_started', inputId: 'a' }]);
  expect(bound.map(row => row.id)).toEqual(['a', ID]);
  expect(reduce(bound, [delta(' continuation')])[1].content).toBe('Earlier output continuation');
});


it('keeps unconfirmed Codex input when its former task group is deleted', () => {
  const image = { type: 'base64' as const, media_type: 'image/png' as const, data: 'image' };
  const rows: ChatMessage[] = [
    { id: 'launch', role: 'user', content: 'same', turnId: 'task', sourceTaskId: 'native-task' },
    { id: 'answer', role: 'assistant', content: 'partial', turnId: 'task', sourceTaskId: 'native-task' },
    { id: 'queued', role: 'user', content: 'same', images: [image], liveInputId: 'queued', turnId: 'task', sourceTaskId: 'native-task' },
  ];
  const failure: StreamEvent = { type: 'error', error: 'Not delivered', undeliveredInputs: [{ inputId: 'queued', text: 'same', images: [image] }] };
  const settled = applyStreamEvent(rows, failure, { engine: 'codex', assistantId: 'answer' });
  expect(applyStreamEvent(settled, failure, { engine: 'codex', assistantId: 'answer' })).toEqual(settled);
  const kept = removeRecoveryTurns(settled, { sourceIds: [], taskIds: ['native-task'] });
  expect(kept.map(row => row.liveInputId)).toEqual(['queued', 'queued']);
  expect(kept[0].images).toEqual([image]);
  // A later native identity binding still makes explicit deletion authoritative.
  const bound = applyStreamEvent(kept, { type: 'system', subtype: 'input_binding', inputId: 'queued', sourceId: 'native-input' }, { engine: 'codex', assistantId: '' });
  expect(removeRecoveryTurns(bound, { sourceIds: ['native-input'], taskIds: [] })).toEqual([]);
});

describe('applyStreamEvent keeps the engine outcome of a tool call (decision-mode verification)', () => {
  const withTool = (): ChatMessage[] => [
    { id: ID, role: 'assistant', content: '', isStreaming: true, toolCalls: [{ id: 't1', name: 'Bash', input: { command: 'npm test' }, isLoading: true }] },
  ];
  it('copies is_error and a numeric exit_code; leaves them absent when not sent', () => {
    const failed = reduce(withTool(), [{ type: 'user', message: { content: [{ tool_use_id: 't1', content: 'x', is_error: true, exit_code: 2 }] } } as StreamEvent]);
    expect(failed[0].toolCalls?.[0]).toMatchObject({ isError: true, exitCode: 2, isLoading: false });
    const silent = reduce(withTool(), [{ type: 'user', message: { content: [{ tool_use_id: 't1', content: 'x' }] } } as StreamEvent]);
    expect(silent[0].toolCalls?.[0]).not.toHaveProperty('isError');
    expect(silent[0].toolCalls?.[0]).not.toHaveProperty('exitCode');
  });
});

describe('secret request cards', () => {
  it('keeps what a question offers, and shows its answer once settled', () => {
    const question = { options: ['A', 'B'] };
    const asked = reduce(seed(), [{ type: 'system', subtype: 'secret_request', secretId: 'q1', prompt: 'A or B?', question }]);
    expect(asked[0].secretRequests).toEqual([{ id: 'q1', prompt: 'A or B?', question, status: 'pending' }]);
    const out = reduce(asked, [{ type: 'system', subtype: 'secret_resolved', secretId: 'q1', outcome: 'submitted', answer: 'B' }]);
    expect(out[0].secretRequests?.[0]).toMatchObject({ status: 'submitted', answer: 'B' });
  });
  const request: StreamEvent = { type: 'system', subtype: 'secret_request', secretId: 's1', prompt: 'sudo password', command: 'ssh build-host sudo -S true' };
  it('adds one pending card to the current bubble, idempotently', () => {
    const out = reduce(seed(), [request, request]);
    expect(out[0].secretRequests).toEqual([{ id: 's1', prompt: 'sudo password', command: 'ssh build-host sudo -S true', status: 'pending' }]);
  });
  it('expires a still-pending card when the run ends, as a replaying viewer sees it', () => {
    // The run's withdrawal frame is dropped once it stops running, so only the request replays.
    const replayed = reduce(seed(), [request]);
    const settled = settleRunningTasks(replayed);
    expect(settled[0].secretRequests?.[0].status).toBe('expired');
    const answered = applyStreamEvent(replayed, { type: 'system', subtype: 'secret_resolved', secretId: 's1', outcome: 'submitted' }, { assistantId: ID });
    expect(settleRunningTasks(answered)[0].secretRequests?.[0].status).toBe('submitted');
    expect(settleRunningTasks(settled)).toBe(settled);
  });
  it('settles the card wherever it lives, and leaves unrelated rows untouched', () => {
    const older: ChatMessage = { ...reduce(seed(), [request])[0], id: 'older' };
    const rows: ChatMessage[] = [older, { id: ID, role: 'assistant', content: '' }];
    const out = applyStreamEvent(rows, { type: 'system', subtype: 'secret_resolved', secretId: 's1', outcome: 'submitted' }, { assistantId: ID });
    expect(out[0].secretRequests?.[0].status).toBe('submitted');
    expect(out[1]).toBe(rows[1]);
    expect(applyStreamEvent(rows, { type: 'system', subtype: 'secret_resolved', secretId: 'other', outcome: 'cancelled' }, { assistantId: ID })).toBe(rows);
  });
});

it('keeps the bytes of an undelivered image that was shown by its run URL', () => {
  const image = { type: 'base64' as const, media_type: 'image/png' as const, data: 'image' };
  const rows: ChatMessage[] = [
    { id: 'q', role: 'user', content: 'look', liveInputId: 'q', images: [{ ...image, data: '', dataLength: 5, url: '/api/session/image?hash=1' }] },
  ];
  const out = reduce(rows, [{ type: 'error', error: 'Not delivered', undeliveredInputs: [{ inputId: 'q', images: [image] }] }]);
  expect(out[0].images).toEqual([image]);
  expect(out[1].streamError).toBe('Not delivered');
});
