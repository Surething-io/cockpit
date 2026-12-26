import { describe, it, expect, vi } from 'vitest';
import { dispatchChat } from './orchestrator';
import { isRunActive, getRunSnapshot, getRunSessionId, requestStop, getRunRecoveries, waitForWriter } from '../sessionRunHub';
import type { EngineSpec, InjectedInput, RunCtx, RunEvent } from './types';
import { editQueue, getQueueView, setQueueDispatcher } from '../sessionQueue';

// ── Contract suite for the shared run-lifecycle skeleton (orchestrator) ──
// Uses fake engine runners (no real SDK/spawn). cwd is omitted so globalState never touches
// disk (orchestrator gates 'loading'/'unread' on cwd). Each test uses a unique runId so the
// in-memory sessionRunHub registry never collides across tests.

let n = 0;
const freshRunId = () => `test-run-${Date.now()}-${n++}`;

function spec(run: (ctx: RunCtx) => Promise<void>): EngineSpec {
  return { name: 'fake', runner: { run } };
}

/** Runner that blocks until the run is aborted (simulates a long in-flight turn). */
const blockingRun = (ctx: RunCtx) =>
  new Promise<void>((resolve) => {
    if (ctx.signal.aborted) return resolve();
    ctx.signal.addEventListener('abort', () => resolve(), { once: true });
  });

async function waitUntil(pred: () => boolean, ms = 1000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('waitUntil timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('orchestrator dispatch contract', () => {
  it('rejects empty content with 400 and starts no run', async () => {
    const out = await dispatchChat(spec(async () => {}), {});
    expect(out).toEqual({ ok: false, status: 400, error: 'Missing prompt or images' });
  });

  it('success: returns runKey, run is active then idle, events recorded', async () => {
    const runId = freshRunId();
    const events: RunEvent[] = [{ type: 'assistant', text: 'hi' }, { type: 'result' }];
    const out = await dispatchChat(
      spec(async (ctx) => {
        for (const e of events) ctx.emit(e);
      }),
      { prompt: 'hello', runId },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.runKey).toBe(runId);
    await waitUntil(() => !isRunActive(out.runKey));
    const snap = getRunSnapshot(out.runKey);
    expect(snap?.status).toBe('idle');
    // synthetic _human user event + the two engine events
    const types = (snap?.events ?? []).map((e) => (e as RunEvent).type);
    expect(types).toContain('assistant');
    expect(types).toContain('result');
  });

  it('#5 idempotency: duplicate active runId → 409', async () => {
    const runId = freshRunId();
    const first = await dispatchChat(spec(blockingRun), { prompt: 'x', runId });
    expect(first.ok).toBe(true);
    const second = await dispatchChat(spec(blockingRun), { prompt: 'x', runId });
    expect(second).toEqual({ ok: false, status: 409, error: 'run already active' });
    if (first.ok) requestStop(first.runKey); // cleanup
  });

  it('#10 guard: duplicate active sessionId → 409', async () => {
    const sessionId = `sess-${Date.now()}-${n++}`;
    const first = await dispatchChat(spec(blockingRun), { prompt: 'x', sessionId });
    expect(first.ok).toBe(true);
    const second = await dispatchChat(spec(blockingRun), { prompt: 'x', sessionId });
    expect(second).toEqual({ ok: false, status: 409, error: 'session is already running' });
    if (first.ok) requestStop(first.runKey);
  });

  it('inject: a mid-run send joins the live run and is seeded as a _human event', async () => {
    const sessionId = `sess-${Date.now()}-${n++}`;
    const got: InjectedInput[] = [];
    const accepting = (ctx: RunCtx) => {
      ctx.acceptInput((input) => { got.push(input); return true; });
      return blockingRun(ctx);
    };
    const first = await dispatchChat(spec(accepting), { prompt: 'x', sessionId });
    expect(first.ok).toBe(true);
    await waitUntil(() => isRunActive(sessionId));
    const runId = freshRunId();
    const second = await dispatchChat(spec(accepting), { prompt: 'also y', sessionId, runId, inject: true });
    expect(second).toEqual({ ok: true, runKey: sessionId, sessionId, injected: true });
    expect(got).toEqual([{ text: 'also y', images: undefined, inputId: runId }]);
    const human = (getRunSnapshot(sessionId)?.events ?? []).filter(
      (e) => (e as { _human?: boolean })._human,
    ) as Array<{ _turnId?: string; message: { content: string } }>;
    expect(human.map((e) => e.message.content)).toEqual(['x', 'also y']);
    expect(human[1]._turnId).toBe(runId);
    requestStop(sessionId);
  });

  it('inject: images sent mid-run ride on the seeded _human event', async () => {
    const sessionId = `sess-${Date.now()}-${n++}`;
    const accepting = (ctx: RunCtx) => {
      ctx.acceptInput(() => true);
      return blockingRun(ctx);
    };
    await dispatchChat(spec(accepting), { prompt: 'x', sessionId });
    await waitUntil(() => isRunActive(sessionId));
    const img = { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' };
    const out = await dispatchChat(spec(accepting), { prompt: 'look', images: [img], sessionId, inject: true });
    expect(out.ok && out.injected).toBe(true);
    const human = (getRunSnapshot(sessionId)?.events ?? []).filter(
      (e) => (e as { _human?: boolean })._human,
    ) as Array<{ _images?: unknown[] }>;
    expect(human[1]._images).toEqual([img]);
    requestStop(sessionId);
  });

  it('seeds an images-only launch as a _human event so viewers render it live', async () => {
    const runId = freshRunId();
    const img = { type: 'base64' as const, media_type: 'image/png' as const, data: 'BBBB' };
    const out = await dispatchChat(spec(blockingRun), { images: [img], runId });
    expect(out.ok).toBe(true);
    const human = (getRunSnapshot(runId)?.events ?? []).filter(
      (e) => (e as { _human?: boolean })._human,
    ) as Array<{ _turnId?: string; _images?: unknown[]; message: { content: string } }>;
    expect(human).toHaveLength(1);
    expect(human[0]).toMatchObject({ _turnId: runId, _images: [img], message: { content: '' } });
    requestStop(runId);
  });

  it('inject: an engine that takes no mid-run input still answers 409', async () => {
    const sessionId = `sess-${Date.now()}-${n++}`;
    const first = await dispatchChat(spec(blockingRun), { prompt: 'x', sessionId });
    expect(first.ok).toBe(true);
    const second = await dispatchChat(spec(blockingRun), { prompt: 'y', sessionId, inject: true });
    expect(second).toEqual({ ok: false, status: 409, error: 'session is already running' });
    requestStop(sessionId);
  });

  it('inject: a run that already closed its input hands the message to a fresh run', async () => {
    const sessionId = `sess-${Date.now()}-${n++}`;
    let finish!: () => void;
    const winding = (ctx: RunCtx) => {
      ctx.acceptInput(() => false); // input closed: still running, but takes nothing more
      return new Promise<void>((resolve) => { finish = resolve; });
    };
    const first = await dispatchChat(spec(winding), { prompt: 'x', sessionId });
    expect(first.ok).toBe(true);
    const prompts: Array<string | undefined> = [];
    const pending = dispatchChat(
      spec(async (ctx) => { prompts.push(ctx.prompt); }),
      { prompt: 'y', sessionId, inject: true },
    );
    await new Promise((r) => setTimeout(r, 20));
    finish();
    const second = await pending;
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.injected).toBeUndefined();
    await waitUntil(() => prompts.length === 1);
    expect(prompts).toEqual(['y']);
  });

  it('inject: a run too slow to finish puts the message and its follow-ups in the queue, and they run once it ends', async () => {
    const sessionId = freshRunId();
    const prompts: Array<string | undefined> = [];
    setQueueDispatcher((_, body) => dispatchChat(spec(async (ctx) => { prompts.push(ctx.prompt); }), body));
    let finish!: () => void;
    const winding = (ctx: RunCtx) => {
      ctx.acceptInput(() => false);
      return new Promise<void>((resolve) => { finish = resolve; });
    };
    const runId = freshRunId();
    const send = () => dispatchChat(spec(blockingRun), {
      prompt: 'y', sessionId, runId, inject: true, engine: 'claude', model: 'm',
      followUps: [{ id: `${runId}-2`, text: 'z', engine: 'claude' }],
    });
    try {
      expect((await dispatchChat(spec(winding), { prompt: 'x', sessionId })).ok).toBe(true);
      vi.useFakeTimers();
      // The same request twice: a retry must not add the messages again.
      for (let i = 0; i < 2; i++) {
        const pending = send();
        await vi.advanceTimersByTimeAsync(10_001);
        expect(await pending).toEqual({ ok: true, runKey: sessionId, sessionId, queued: true });
      }
      vi.useRealTimers();
      expect(getQueueView(sessionId)).toMatchObject({ items: [{ id: runId, text: 'y' }, { text: 'z' }], paused: null });
      expect(prompts).toEqual([]);
      finish();
      await waitUntil(() => prompts.length === 2);
      expect(prompts).toEqual(['y', 'z']);
      expect(getQueueView(sessionId).items).toEqual([]);
    } finally {
      vi.useRealTimers();
      setQueueDispatcher(dispatchChat);
    }
  });

  it('inject: withdrawing a registered sink closes input while the writer is still held', async () => {
    const sessionId = freshRunId();
    let finish!: () => void;
    let close!: () => void;
    const first = await dispatchChat(spec((ctx) => {
      ctx.acceptInput(() => true);
      close = () => ctx.acceptInput(null);
      return new Promise<void>((resolve) => { finish = resolve; });
    }), { prompt: 'first', sessionId });
    expect(first.ok).toBe(true);
    close();
    const prompts: Array<string | undefined> = [];
    const pending = dispatchChat(spec(async (ctx) => { prompts.push(ctx.prompt); }), { prompt: 'after close', sessionId, inject: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prompts).toEqual([]);
    finish();
    expect((await pending).ok).toBe(true);
    await waitUntil(() => prompts.length === 1);
    expect(prompts).toEqual(['after close']);
  });

  it('failure: runner throws → terminal status error + error event appended', async () => {
    const runId = freshRunId();
    const out = await dispatchChat(
      spec(async () => {
        throw new Error('boom');
      }),
      { prompt: 'x', runId },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    await waitUntil(() => !isRunActive(out.runKey));
    const snap = getRunSnapshot(out.runKey);
    expect(snap?.status).toBe('error');
    expect((snap?.events ?? []).some((e) => (e as RunEvent).type === 'error')).toBe(true);
  });

  it('rekey: new session → getRunSessionId returns the real id after completion', async () => {
    const runId = freshRunId();
    const realId = `real-${Date.now()}-${n++}`;
    const out = await dispatchChat(
      spec(async (ctx) => {
        ctx.rekey(realId);
        ctx.emit({ type: 'result' });
      }),
      { prompt: 'x', runId },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    await waitUntil(() => !isRunActive(realId) && !isRunActive(runId));
    expect(getRunSessionId(realId)).toBe(realId);
  });

  it('rekey same-value (engine uses runId AS its session id, e.g. ollama): getRunSessionId still resolves it', async () => {
    // Regression for the ollama scheduled-task degradation: rekey(currentKey) where the real id
    // equals the runId must still record r.sessionId, else getRunSessionId returns null and the
    // scheduler never rebinds → every round starts fresh.
    const runId = freshRunId();
    const out = await dispatchChat(
      spec(async (ctx) => {
        ctx.rekey(ctx.currentKey()); // realId === runId
        ctx.emit({ type: 'result' });
      }),
      { prompt: 'x', runId },
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    await waitUntil(() => !isRunActive(out.runKey));
    expect(getRunSessionId(out.runKey)).toBe(runId);
  });

  it('stop: requestStop aborts the runner → terminal idle', async () => {
    const runId = freshRunId();
    const out = await dispatchChat(spec(blockingRun), { prompt: 'x', runId });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(isRunActive(out.runKey)).toBe(true);
    requestStop(out.runKey);
    await waitUntil(() => !isRunActive(out.runKey));
    expect(getRunSnapshot(out.runKey)?.status).toBe('idle');
  });

  it.each(['return', 'throw'] as const)('stop: drains recovery before %s and fences the old context after writer handoff', async (exit) => {
    const sessionId = freshRunId();
    const runId = freshRunId();
    let old!: RunCtx;
    let finish!: () => void;
    const draining = new Promise<void>((resolve) => { finish = resolve; });
    const binding = { type: 'system', subtype: 'input_binding', inputId: runId, sourceId: 'native-input' };
    const recovery = { type: 'error', error: 'Input cancelled', undeliveredInputs: [{ inputId: runId, text: 'first' }] };
    await dispatchChat(spec(async ctx => {
      old = ctx;
      await draining;
      if (exit === 'throw') throw new Error('Cancelled');
    }), { prompt: 'first', sessionId, runId });
    try {
      requestStop(sessionId);
      old.emit({ type: 'assistant', text: 'late output' });
      old.emit({ type: 'error', error: 'late ordinary error' });
      old.emit(binding);
      old.emit(recovery);
      const stopped = getRunSnapshot(sessionId)!;
      expect(stopped).toMatchObject({ status: 'idle', writerActive: true });
      expect(stopped.events).toContainEqual(binding);
      expect(stopped.events).toContainEqual(recovery);
      expect(stopped.events).not.toContainEqual({ type: 'assistant', text: 'late output' });
      expect(stopped.events).not.toContainEqual({ type: 'error', error: 'late ordinary error' });

      let successor: RunCtx | undefined;
      const pending = dispatchChat(spec(ctx => { successor = ctx; return blockingRun(ctx); }),
        { prompt: 'next', sessionId, runId: freshRunId() });
      expect(successor).toBeUndefined();
      finish();
      expect((await pending).ok).toBe(true);
      // A stop is never a failure, so it leaves no recovery copy behind.
      expect(getRunRecoveries(sessionId)).toEqual([]);
      const before = getRunSnapshot(sessionId);
      old.emit(binding);
      old.emit(recovery);
      old.emit({ type: 'assistant', text: 'obsolete callback' });
      expect(getRunSnapshot(sessionId)).toEqual(before);
      successor!.emit({ type: 'assistant', text: 'new output' });
      expect(getRunSnapshot(sessionId)?.events).toContainEqual({ type: 'assistant', text: 'new output' });
    } finally {
      finish();
      requestStop(sessionId);
      await waitForWriter(sessionId, 1000);
    }
  });

  // Contract A (server/sessionQueue.ts) at its real entry: follow-ups sent with a turn
  // belong to the server from the tick the run starts — they are there however fast the
  // turn ends and whether or not the sending page is still open — and the turn's outcome
  // decides whether they go on.
  for (const outcome of ['idle', 'error'] as const) {
    it(`follow-ups ride on the dispatch of a new session; first turn ends ${outcome}`, async () => {
      const runId = freshRunId();
      const sid = `sess-follow-${runId}`;
      const out = await dispatchChat(
        spec(async (ctx) => {
          ctx.rekey(sid);
          if (outcome === 'error') throw new Error('boom');
        }),
        {
          prompt: 'A', runId,
          followUps: [{ id: `${runId}-b`, text: 'B', engine: 'fake' }, { id: `${runId}-c`, text: 'C', engine: 'fake' }],
        },
      );
      expect(out.ok).toBe(true);
      await waitUntil(() => !isRunActive(sid) && getQueueView(sid).paused !== null);
      const view = getQueueView(sid);
      expect(view.items.map((item) => item.text)).toEqual(['B', 'C']);
      // error → paused by the outcome; idle → woken, and stopped only because the fake
      // engine is not a registered one (so nothing real runs).
      expect(view.paused).toEqual(outcome === 'error'
        ? { reason: 'error' }
        : { reason: 'dispatch', error: 'unknown engine: fake' });
    });
  }
  // Contract A at the entry: a sequence is accepted or refused WHOLE before anything starts.
  // Malformed follow-ups are refused with no run and no lease; a first turn that cannot start
  // leaves the whole unsent sequence — its first message included — paused on the server.
  const MALFORMED: unknown[] = [
    'x', {}, [null], [{ engine: 'fake' }], [{ text: null, engine: 'fake' }], [{ text: 'B' }],
    [{ text: 'B', engine: 'fake', params: null }], [{ text: 'B', engine: 'fake', images: [1] }],
  ];
  for (const followUps of MALFORMED) {
    it(`malformed follow-ups are refused before anything starts: ${JSON.stringify(followUps)}`, async () => {
      const runId = freshRunId();
      let ran = false;
      const out = await dispatchChat(spec(async () => { ran = true; }), {
        prompt: 'A', runId, followUps: followUps as never,
      });
      expect(out).toMatchObject({ ok: false, status: 400 });
      expect(ran).toBe(false);
      expect(isRunActive(runId)).toBe(false);
      expect(await waitForWriter(runId, 10)).toBe(true);
    });
  }

  for (const exit of ['preflight refused', 'session busy', 'stopped before start'] as const) {
    it(`a sequence whose first turn cannot start is held whole and paused: ${exit}`, async () => {
      const runId = freshRunId();
      const sessionId = exit === 'session busy' ? `busy-${runId}` : undefined;
      if (sessionId) await dispatchChat(spec(blockingRun), { prompt: 'live', sessionId, runId: `${runId}-live` });
      const engine: EngineSpec = {
        ...spec(async () => {}),
        ...(exit === 'preflight refused' && { preflight: async () => ({ ok: false as const, status: 400, error: 'no key' }) }),
      };
      const out = await dispatchChat(engine, {
        prompt: 'A', runId, ...(sessionId && { sessionId }),
        ...(exit === 'stopped before start' && { shouldStart: () => false }),
        followUps: [{ id: `${runId}-b`, text: 'B', engine: 'fake' }, { id: `${runId}-c`, text: 'C', engine: 'fake' }],
      });
      expect(out.ok).toBe(false);
      const key = sessionId ?? runId;
      expect(getQueueView(key).items.map((item) => item.text)).toEqual(['A', 'B', 'C']);
      expect(getQueueView(key).paused?.reason).toBe('dispatch');
      expect(isRunActive(runId)).toBe(false);
      editQueue(key, { action: 'clear' });
      if (sessionId) { requestStop(sessionId); await waitForWriter(sessionId, 1000); }
    });
  }

  it('a turn told not to start does not start', async () => {
    const runId = freshRunId();
    let ran = false;
    const out = await dispatchChat(spec(async () => { ran = true; }), { prompt: 'A', runId, shouldStart: () => false });
    expect(out).toMatchObject({ ok: false, status: 409 });
    expect(ran).toBe(false);
    expect(isRunActive(runId)).toBe(false);
  });
  // A new chat's sequence held or attached at the entry knows it has no session yet, for
  // both ways the entry can leave it: resume must start a NEW session, not resume the run id.
  for (const exit of ['first turn never started', 'first turn failed before an id'] as const) {
    it(`a new chat's sequence resumes as a new session: ${exit}`, async () => {
      const runId = freshRunId();
      const seen: Array<string | undefined> = [];
      setQueueDispatcher(async (_spec, body) => { seen.push(body.sessionId); return { ok: false, status: 400, error: 'recorded' }; });
      try {
        const engine: EngineSpec = {
          ...spec(async () => { throw new Error('boom'); }),
          ...(exit === 'first turn never started' && { preflight: async () => ({ ok: false as const, status: 400, error: 'no key' }) }),
        };
        // `engine: 'claude'` so the held steps name a registered engine and reach the dispatcher.
        await dispatchChat(engine, { prompt: 'A', runId, engine: 'claude', followUps: [{ id: `${runId}-b`, text: 'B', engine: 'claude' }] });
        await waitUntil(() => getQueueView(runId).paused !== null);
        editQueue(runId, { action: 'resume' });
        await waitUntil(() => seen.length > 0);
        expect(seen).toEqual([undefined]);
      } finally {
        setQueueDispatcher(dispatchChat);
        editQueue(runId, { action: 'clear' });
      }
    });
  }
});

