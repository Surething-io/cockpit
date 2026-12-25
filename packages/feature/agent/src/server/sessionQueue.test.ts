// Contracts of server/sessionQueue.ts, each checked over its whole input space rather
// than by example: A (the server owns a sequence from the first tick), B (wake on any
// lease release; the run's outcome decides), C (one mutate: unique ids, growing
// revision, idempotent retries, validated edits).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendRun, beginTranscriptEdit, markRunIdle, rekeyRun, releaseRun, requestStop, startRun, isSessionBusy,
} from './sessionRunHub';
import type { DispatchParams } from './engines/types';

vi.mock('./engines/registry', () => ({
  getEngineSpec: (name: string) => (name === 'nope' ? undefined : { name }),
}));

const {
  attachFollowUps, enqueue, editQueue, getQueueView, parseIncomingMessages, parseQueueEdit, resetQueuesForTest,
  holdSequence, restartForTest, setQueueDispatcher, stopQueue, viewQueue,
} = await import('./sessionQueue');

// A fake engine on the real run hub: a dispatch starts a run under the session it names.
// `gate` stands for a slow preflight (an Ollama catalog request): the dispatch has taken
// the head but has not registered a run yet.
const dispatched: DispatchParams[] = [];
let rejectNext: string | null = null;
let gate: Promise<void> | null = null;
setQueueDispatcher(async (_spec, body) => {
  if (gate) await gate;
  if (body.shouldStart && !body.shouldStart()) return { ok: false, status: 409, error: 'stopped before start' };
  if (rejectNext) {
    const error = rejectNext;
    rejectNext = null;
    return { ok: false, status: 400, error };
  }
  dispatched.push(body);
  // No session id = a new session: the run lives under its run id until the engine reveals one.
  const key = body.sessionId ?? body.runId!;
  if (!startRun(key, body.cwd ?? '', body.prompt as string, body.runId)) return { ok: false, status: 409, error: 'run already active' };
  return { ok: true, runKey: key, sessionId: body.sessionId ?? null };
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const prompts = () => dispatched.map((d) => d.prompt);
const texts = (key: string) => getQueueView(key).items.map((item) => item.text);
const msg = (text: string, id?: string) => ({ ...(id ? { id } : {}), text, engine: 'claude', params: { model: `m-${text}` } });

type Outcome = 'idle' | 'error' | 'stopped' | 'plan';
const OUTCOMES: Outcome[] = ['idle', 'error', 'stopped', 'plan'];
/** End the live run under `key` the given way and release its lease. */
function end(key: string, outcome: Outcome) {
  if (outcome === 'plan') appendRun(key, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ExitPlanMode', input: {} }] } });
  if (outcome === 'stopped') requestStop(key);
  else markRunIdle(key, outcome === 'error' ? 'error' : 'idle');
  releaseRun(key);
}
const pauseFor = (outcome: Outcome) => (outcome === 'idle' ? null : { reason: outcome });

let n = 0;
let sid = '';
beforeEach(() => {
  resetQueuesForTest();
  dispatched.length = 0;
  rejectNext = null;
  gate = null;
  sid = `S-${++n}`;
});

describe('A — the server owns a sequence from the first tick', () => {
  // Every first-run outcome × the session id known or not when the sequence started ×
  // whether the page is still there (it never matters: nothing waits in the page).
  for (const outcome of OUTCOMES) {
    for (const idKnown of [true, false]) {
      it(`follow-ups attached at start: first run ${outcome}, session id ${idKnown ? 'known' : 'revealed later'}`, async () => {
        const runKey = idKnown ? sid : `run-${sid}`;
        startRun(runKey, '/p', 'A');
        attachFollowUps(runKey, '/p', [msg('B'), msg('C')], { sessionless: !idKnown });
        if (!idKnown) rekeyRun(runKey, sid);
        expect(texts(sid)).toEqual(['B', 'C']);           // visible under the session id at once
        end(sid, outcome); await flush();
        expect(getQueueView(sid).paused).toEqual(pauseFor(outcome));
        if (outcome === 'idle') {
          expect(prompts()).toEqual(['B']);
          expect(dispatched[0]).toMatchObject({ sessionId: sid, cwd: '/p', engine: 'claude', model: 'm-B' });
          expect(texts(sid)).toEqual(['C']);
          markRunIdle(sid); releaseRun(sid); await flush();
        } else {
          expect(prompts()).toEqual([]);
          expect(texts(sid)).toEqual(['B', 'C']);
        }
      });
    }
  }

  // Queued behind a live run × that run's outcome × the request arriving before or after
  // the run ended.
  for (const outcome of OUTCOMES) {
    for (const arrival of ['before end', 'after end'] as const) {
      it(`queued behind a live run that ends ${outcome}, request arriving ${arrival}`, async () => {
        startRun(sid, '/p', 'A');
        if (arrival === 'after end') end(sid, outcome);
        enqueue({ key: sid, cwd: '/p', messages: [msg('B')], afterLiveRun: true });
        if (arrival === 'before end') end(sid, outcome);
        await flush();
        expect(getQueueView(sid).paused).toEqual(pauseFor(outcome));
        expect(prompts()).toEqual(outcome === 'idle' ? ['B'] : []);
        if (outcome === 'idle') { markRunIdle(sid); releaseRun(sid); }
      });
    }
  }

  it('queued behind a new session\'s run by its provisional key moves to the session id', async () => {
    const runKey = `run-${sid}`;
    startRun(runKey, '/p', 'A');
    enqueue({ key: runKey, cwd: '/p', messages: [msg('B')], afterLiveRun: true });
    rekeyRun(runKey, sid);
    expect(texts(runKey)).toEqual([]);
    expect(texts(sid)).toEqual(['B']);
    end(sid, 'idle'); await flush();
    expect(dispatched[0]).toMatchObject({ prompt: 'B', sessionId: sid });
    markRunIdle(sid); releaseRun(sid);
  });

  it('a key that was already rekeyed resolves to the session id', async () => {
    const runKey = `run-${sid}`;
    startRun(runKey, '/p', 'A');
    rekeyRun(runKey, sid);
    enqueue({ key: runKey, cwd: '/p', messages: [msg('B')], afterLiveRun: true });
    expect(texts(sid)).toEqual(['B']);
    end(sid, 'idle'); await flush(); markRunIdle(sid); releaseRun(sid);
  });

  it('each message keeps the params it was queued with', async () => {
    startRun(sid, '/p', 'A');
    enqueue({ key: sid, cwd: '/p', messages: [msg('B'), msg('C')], afterLiveRun: true });
    end(sid, 'idle'); await flush(); end(sid, 'idle'); await flush();
    expect(dispatched.map((d) => d.model)).toEqual(['m-B', 'm-C']);
    markRunIdle(sid); releaseRun(sid);
  });
});

describe('B — wake on any lease release; the outcome decides', () => {
  // Every holder of the lease at Resume time (a run and an edit exclude each other); the
  // queue must go the moment it is free, with no further run ending to trigger it.
  for (const holder of ['none', 'run', 'edit'] as const) {
    it(`resume while the lease is held by: ${holder}`, async () => {
      startRun(sid, '/p', 'A');
      enqueue({ key: sid, cwd: '/p', messages: [msg('B')], afterLiveRun: true });
      end(sid, 'stopped'); await flush();
      let releaseEdit: (() => void) | null = null;
      if (holder === 'run') startRun(sid, '/p', 'typed by hand');
      if (holder === 'edit') releaseEdit = beginTranscriptEdit(sid);
      editQueue(sid, { action: 'resume' }); await flush();
      expect(prompts()).toEqual(holder === 'none' ? ['B'] : []);
      if (holder === 'run') { markRunIdle(sid); releaseRun(sid); }
      releaseEdit?.();
      await flush();
      expect(prompts()).toEqual(['B']);
      expect(isSessionBusy(sid)).toBe(true);
      markRunIdle(sid); releaseRun(sid);
    });
  }

  it('a hand-typed turn while paused does not resume the queue', async () => {
    startRun(sid, '/p', 'first');
    enqueue({ key: sid, cwd: '/p', messages: [msg('A')], afterLiveRun: true });
    end(sid, 'stopped'); await flush();
    startRun(sid, '/p', 'typed');
    end(sid, 'idle'); await flush();
    expect(prompts()).toEqual([]);
    expect(texts(sid)).toEqual(['A']);
  });

  it('a refused dispatch keeps the message and pauses with the reason', async () => {
    rejectNext = 'API key is not configured';
    enqueue({ key: sid, cwd: '/p', messages: [msg('A'), msg('B')] });
    await flush();
    expect(texts(sid)).toEqual(['A', 'B']);
    expect(getQueueView(sid).paused).toEqual({ reason: 'dispatch', error: 'API key is not configured' });
  });

  it('an unknown engine pauses instead of dropping the message', async () => {
    enqueue({ key: sid, cwd: '/p', messages: [{ text: 'A', engine: 'nope' }] });
    await flush();
    expect(texts(sid)).toEqual(['A']);
    expect(getQueueView(sid).paused?.reason).toBe('dispatch');
  });
});

describe("A' — Stop pauses the queue at every moment, the starting window included", () => {
  // What the stop route does: stop the run under the key, and pause the key's queue.
  const stop = (key: string) => { requestStop(key); stopQueue(key); };
  for (const moment of ['while the run is live', 'while the next turn is starting', 'after the next turn started'] as const) {
    it(`Stop ${moment}`, async () => {
      startRun(sid, '/p', 'A');
      enqueue({ key: sid, cwd: '/p', messages: [msg('B'), msg('C')], afterLiveRun: true });
      let open: () => void = () => {};
      if (moment === 'while the next turn is starting') gate = new Promise((resolve) => { open = resolve; });
      if (moment === 'while the run is live') {
        stop(sid); releaseRun(sid);
      } else {
        markRunIdle(sid); releaseRun(sid); await flush();
        stop(sid);
        open(); await flush();
        if (moment === 'after the next turn started') releaseRun(sid);
      }
      await flush();
      expect(getQueueView(sid).paused).toEqual({ reason: 'stopped' });
      expect(texts(sid)).toEqual(moment === 'after the next turn started' ? ['C'] : ['B', 'C']);
      expect(prompts()).toEqual(moment === 'after the next turn started' ? ['B'] : []);
      expect(isSessionBusy(sid)).toBe(false);
    });
  }
});

describe('D — every key a session ever had reaches its queue', () => {
  // A new chat whose first turn ended before the engine revealed a session id: there is no
  // session to resume, so what waits under the run id must start a NEW one — and the rest of
  // the sequence must follow that new session, reachable by the key the window still holds.
  for (const how of ['attached, first turn failed', 'held, first turn never started'] as const) {
    it(`a sequence of a new chat that never got an id resumes as a new session (${how})`, async () => {
      const runKey = `run-${sid}`;
      if (how === 'attached, first turn failed') {
        startRun(runKey, '/p', 'A');
        attachFollowUps(runKey, '/p', [msg('B'), msg('C')], { sessionless: true });
        end(runKey, 'error');
      } else {
        holdSequence(runKey, '/p', [msg('B'), msg('C')], 'no key', { sessionless: true });
      }
      await flush();
      expect(viewQueue(runKey).paused).not.toBeNull();
      editQueue(runKey, { action: 'resume' }); await flush();
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].sessionId).toBeUndefined();
      expect(dispatched[0].prompt).toBe('B');
      const newRun = dispatched[0].runId!;
      rekeyRun(newRun, sid);
      expect(viewQueue(runKey).sessionId).toBe(sid);
      expect(viewQueue(runKey).items.map((item) => item.text)).toEqual(['C']);
      end(sid, 'idle'); await flush();
      expect(dispatched[1]).toMatchObject({ prompt: 'C', sessionId: sid });
      markRunIdle(sid); releaseRun(sid);
    });
  }

  it('a provisional key keeps reaching the queue after the session got its id, and views list it', async () => {
    const runKey = `run-${sid}`;
    startRun(runKey, '/p', 'A');
    rekeyRun(runKey, sid);
    enqueue({ key: sid, cwd: '/p', messages: [msg('B', `${sid}-b`), msg('C')], afterLiveRun: true });
    const view = viewQueue(runKey);
    expect(view.sessionId).toBe(sid);
    expect(view.aliases).toContain(runKey);
    expect(editQueue(runKey, { action: 'remove', id: `${sid}-b` })).not.toBeNull();
    expect(texts(sid)).toEqual(['C']);
    markRunIdle(sid); releaseRun(sid); await flush(); markRunIdle(sid); releaseRun(sid);
  });

  it("a restarted server's view of a queue it no longer has is newer than any view before", async () => {
    startRun(sid, '/p', 'live');
    enqueue({ key: sid, cwd: '/p', messages: [msg('A')], afterLiveRun: true });
    for (let i = 0; i < 500; i++) editQueue(sid, { action: 'resume' }); // a burst of changes
    const last = getQueueView(sid).revision;
    markRunIdle(sid); editQueue(sid, { action: 'clear' }); releaseRun(sid);
    restartForTest();
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(viewQueue(sid).revision).toBeGreaterThan(last);
    expect(viewQueue(sid).items).toEqual([]);
  });
});

describe('C — one mutate: unique ids, growing revision, idempotent retries', () => {
  // Deterministic PRNG so a failure reproduces.
  function rng(seed: number) {
    return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  }

  it('random edit sequences never duplicate or invent a message, and the revision always grows', () => {
    const random = rng(42);
    for (let round = 0; round < 200; round++) {
      const key = `R-${round}`;
      startRun(key, '/p', 'live'); // keep it busy so nothing dispatches
      const alive = new Set<string>();
      let lastRevision = 0;
      for (let step = 0; step < 30; step++) {
        const ids = getQueueView(key).items.map((item) => item.id);
        const pick = () => (ids.length && random() < 0.8 ? ids[Math.floor(random() * ids.length)] : `ghost-${step}`);
        const r = random();
        if (r < 0.3) {
          const id = random() < 0.3 && ids.length ? ids[0] : `m-${round}-${step}`; // sometimes a retry
          enqueue({ key, cwd: '/p', messages: [msg(`t${step}`, id)], afterLiveRun: true });
          if (!alive.has(id) && !ids.includes(id) && id.startsWith('m-')) alive.add(id);
        } else if (r < 0.55) {
          const shuffled = [...ids, ...ids.slice(0, 2), 'ghost'].sort(() => random() - 0.5); // duplicates + unknown
          editQueue(key, { action: 'reorder', ids: shuffled });
        } else if (r < 0.7) {
          const id = pick();
          editQueue(key, { action: 'remove', id });
          alive.delete(id);
        } else if (r < 0.85) {
          const id = pick();
          const empty = random() < 0.2;
          editQueue(key, { action: 'update', id, text: empty ? '  ' : `u${step}` });
          if (empty) alive.delete(id);
        } else if (r < 0.9) {
          editQueue(key, { action: 'clear' });
          alive.clear();
        } else {
          editQueue(key, { action: 'resume' });
        }
        const view = getQueueView(key);
        const viewIds = view.items.map((item) => item.id);
        expect(new Set(viewIds).size).toBe(viewIds.length);       // each message at most once
        expect(new Set(viewIds)).toEqual(alive);                   // nothing invented, nothing lost
        expect(view.revision).toBeGreaterThanOrEqual(lastRevision);
        lastRevision = view.revision;
      }
      markRunIdle(key); releaseRun(key);
    }
  });

  it('a retried request adds nothing, also after the message has run', async () => {
    enqueue({ key: sid, cwd: '/p', messages: [msg('A', 'id-a'), msg('B', 'id-b')] });
    await flush();
    expect(prompts()).toEqual(['A']);
    enqueue({ key: sid, cwd: '/p', messages: [msg('A', 'id-a'), msg('B', 'id-b')] });
    expect(texts(sid)).toEqual(['B']);
    markRunIdle(sid); releaseRun(sid); await flush();
    markRunIdle(sid); releaseRun(sid); await flush();
    expect(prompts()).toEqual(['A', 'B']);
  });

  // Contract C across keys: an engine that replaces its thread rekeys the session; a retry of
  // the original request, sent to either key, must not bring back a message already taken.
  for (const when of ['before the head was taken', 'after the head was taken'] as const) {
    for (const retryTo of ['the old key', 'the new key'] as const) {
      it(`a retry after the session moved (${when}, sent to ${retryTo}) adds nothing`, async () => {
        const moved = `${sid}-thread2`;
        const batch = () => [msg('B', `${sid}-b`), msg('C', `${sid}-c`)];
        startRun(sid, '/p', 'A');
        enqueue({ key: sid, cwd: '/p', messages: batch(), afterLiveRun: true });
        if (when === 'after the head was taken') { markRunIdle(sid); releaseRun(sid); await flush(); }
        rekeyRun(sid, moved);
        enqueue({ key: retryTo === 'the old key' ? sid : moved, cwd: '/p', messages: batch(), afterLiveRun: true });
        expect([...texts(moved), ...texts(sid)]).toEqual(when === 'after the head was taken' ? ['C'] : ['B', 'C']);
        editQueue(moved, { action: 'clear' }); markRunIdle(moved); releaseRun(moved);
      });
    }
  }

  it('every change, emptying included, yields a strictly newer revision', () => {
    startRun(sid, '/p', 'live');
    const revisions = [getQueueView(sid).revision];
    enqueue({ key: sid, cwd: '/p', messages: [msg('A')] });
    revisions.push(getQueueView(sid).revision);
    editQueue(sid, { action: 'clear' });
    revisions.push(getQueueView(sid).revision);
    enqueue({ key: sid, cwd: '/p', messages: [msg('B')] });
    revisions.push(getQueueView(sid).revision);
    for (let i = 1; i < revisions.length; i++) expect(revisions[i]).toBeGreaterThan(revisions[i - 1]);
    markRunIdle(sid); releaseRun(sid);
  });

  it('edits are parsed per action: anything missing or mistyped is refused', () => {
    const valid = [
      { action: 'remove', id: 'a' }, { action: 'update', id: 'a', text: '' },
      { action: 'reorder', ids: [] }, { action: 'resume' }, { action: 'clear' },
    ];
    for (const edit of valid) expect(typeof parseQueueEdit(edit)).toBe('object');
    const invalid = [
      null, 'x', {}, { action: 'nope' },
      { action: 'remove' }, { action: 'remove', id: 1 }, { action: 'remove', id: '' },
      { action: 'update', id: 'a' }, { action: 'update', text: 'x' }, { action: 'update', id: 'a', text: 3 },
      { action: 'reorder' }, { action: 'reorder', ids: 'a' }, { action: 'reorder', ids: [1] },
    ];
    for (const edit of invalid) expect(typeof parseQueueEdit(edit)).toBe('string');
  });

  it('incoming messages are parsed field by field: anything missing or mistyped is refused', () => {
    const valid = [
      [], [{ text: 'a', engine: 'claude' }], [{ id: 'x', text: '', engine: 'codex', params: {}, images: [] }],
      [{ text: 'a', engine: 'claude', images: [{ type: 'base64', media_type: 'image/png', data: 'AA' }] }],
    ];
    for (const list of valid) expect(Array.isArray(parseIncomingMessages(list))).toBe(true);
    const invalid = [
      null, 'x', {}, [null], [{}], [{ text: null, engine: 'claude' }], [{ engine: 'claude' }], [{ text: 'a' }],
      [{ text: 'a', engine: 3 }], [{ text: 'a', engine: 'claude', id: 3 }], [{ text: 'a', engine: 'claude', params: null }],
      [{ text: 'a', engine: 'claude', params: 'x' }], [{ text: 'a', engine: 'claude', images: 'x' }],
      [{ text: 'a', engine: 'claude', images: [1] }], [{ text: 'a', engine: 'claude', images: [{ data: 3 }] }],
    ];
    for (const list of invalid) expect(typeof parseIncomingMessages(list)).toBe('string');
  });

  it('skips blank messages', () => {
    startRun(sid, '/p', 'busy');
    enqueue({ key: sid, cwd: '/p', messages: [msg('  '), msg('A')] });
    expect(texts(sid)).toEqual(['A']);
    markRunIdle(sid); releaseRun(sid);
  });
});

describe('E — an owned message', () => {
  const owned = (text: string, claim: () => Promise<boolean> = async () => true) => {
    const log: string[] = [];
    return {
      log,
      message: { ...msg(text), owner: {
        claim: () => { log.push('claim'); return claim(); },
        requeued: () => { log.push('requeued'); },
        left: (d: { type: string }) => { log.push(d.type); },
      } },
    };
  };

  it('is asked before its turn, then told it started', async () => {
    const { log, message } = owned('A');
    enqueue({ key: sid, cwd: '/p', messages: [message] });
    await vi.waitFor(() => expect(log).toEqual(['claim', 'started']));
    end(sid, 'idle');
  });

  it('is dropped when its owner declines, and the next message goes', async () => {
    const { log, message } = owned('A', async () => false);
    enqueue({ key: sid, cwd: '/p', messages: [message, msg('B')] });
    await vi.waitFor(() => expect(prompts()).toEqual(['B']));
    expect(log).toEqual(['claim', 'removed']);
    end(sid, 'idle');
  });

  it.each(['dispatch refused', 'claim throws'])('goes back to its owner, not into a pause: %s', async (how) => {
    if (how === 'dispatch refused') rejectNext = 'no key';
    const { log, message } = owned('A', async () => { if (how === 'claim throws') throw new Error('gone'); return true; });
    enqueue({ key: sid, cwd: '/p', messages: [message, msg('B')] });
    await vi.waitFor(() => expect(prompts()).toEqual(['B']));
    expect(log).toEqual(['claim', 'refused']);
    expect(getQueueView(sid).paused).toBeNull();
    end(sid, 'idle');
  });

  it('waits again when stopped or beaten to the session, and is told once when removed', async () => {
    let open!: () => void;
    gate = new Promise((resolve) => { open = resolve; });
    const { log, message } = owned('A');
    enqueue({ key: sid, cwd: '/p', messages: [message] });
    await flush();
    stopQueue(sid);
    open();
    await vi.waitFor(() => expect(log).toEqual(['claim', 'requeued']));
    expect(getQueueView(sid)).toMatchObject({ items: [{ text: 'A' }], paused: { reason: 'stopped' } });

    gate = new Promise((resolve) => { open = resolve; });
    editQueue(sid, { action: 'resume' });
    await flush();
    startRun(sid, '/p', 'by hand');
    open();
    await vi.waitFor(() => expect(log).toEqual(['claim', 'requeued', 'claim', 'requeued']));
    expect(getQueueView(sid).paused).toBeNull();
    editQueue(sid, { action: 'clear' });
    expect(log.slice(4)).toEqual(['removed']);
    end(sid, 'idle');
  });

  it('cannot be claimed over HTTP: the parser drops an owner', () => {
    expect(parseIncomingMessages([{ text: 'A', engine: 'claude', owner: {} }])).toEqual([{ text: 'A', engine: 'claude' }]);
  });
});
