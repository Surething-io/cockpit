import { beforeEach, describe, expect, it } from 'vitest';
import { clearParsedHistory, memoParsedHistory } from './parsedHistoryCache';
import type { ChatMessage } from './api/session/transcriptParsers';

const user = (id: string): ChatMessage => ({ id, role: 'user', content: id });

function counter(messages: ChatMessage[] = [user('u1')]) {
  const state = { calls: 0 };
  const parse = async () => { state.calls++; return { parsed: { messages } }; };
  return { state, parse };
}

beforeEach(() => clearParsedHistory());

describe('memoParsedHistory', () => {
  it('shares one parse between concurrent and later reads of the same stamp', async () => {
    const { state, parse } = counter();
    const [a, b] = await Promise.all([memoParsedHistory('k', 's1', 10, 'e', parse), memoParsedHistory('k', 's1', 10, 'e', parse)]);
    const c = await memoParsedHistory('k', 's1', 10, 'e', parse);
    expect(state.calls).toBe(1);
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(a.projection.turns).toHaveLength(1);
  });

  it('reparses when the stamp moves and keeps only the newest version per key', async () => {
    const { state, parse } = counter();
    await memoParsedHistory('k', 's1', 10, 'e', parse);
    await memoParsedHistory('k', 's2', 10, 'e', parse);
    await memoParsedHistory('k', 's1', 10, 'e', parse);
    expect(state.calls).toBe(3);
  });

  it('never retains a failed parse', async () => {
    let fail = true;
    const parse = async () => {
      if (fail) throw new Error('boom');
      return { parsed: { messages: [user('u1')] } };
    };
    await expect(memoParsedHistory('k', 's1', 10, 'e', parse)).rejects.toThrow('boom');
    fail = false;
    await expect(memoParsedHistory('k', 's1', 10, 'e', parse)).resolves.toMatchObject({ parsed: { messages: [{ id: 'u1' }] } });
  });

  it('bypasses the memo for a null key', async () => {
    const { state, parse } = counter();
    await memoParsedHistory(null, 's1', 10, 'e', parse);
    await memoParsedHistory(null, 's1', 10, 'e', parse);
    expect(state.calls).toBe(2);
  });

  it('does not retain a transcript over the byte budget', async () => {
    const { state, parse } = counter();
    const huge = 512 * 1024 * 1024;
    const [a, b] = await Promise.all([memoParsedHistory('big', 's1', huge, 'e', parse), memoParsedHistory('big', 's1', huge, 'e', parse)]);
    expect(a).toBe(b);
    await memoParsedHistory('big', 's1', huge, 'e', parse);
    expect(state.calls).toBe(2);
  });

  it('evicts the least recently used key past the slot limit', async () => {
    const { state, parse } = counter();
    for (let i = 0; i < 9; i++) await memoParsedHistory(`k${i}`, 's', 1, 'e', parse);
    expect(state.calls).toBe(9);
    await memoParsedHistory('k8', 's', 1, 'e', parse);
    expect(state.calls).toBe(9);
    await memoParsedHistory('k0', 's', 1, 'e', parse);
    expect(state.calls).toBe(10);
  });

  it('projects with the coordinate epoch it was given', async () => {
    const { parse } = counter();
    const a = await memoParsedHistory('a', 's', 1, 'epoch-1', parse);
    const b = await memoParsedHistory('b', 's', 1, 'epoch-2', parse);
    expect(a.projection.proofs[0]).not.toBe(b.projection.proofs[0]);
  });

  // A growing transcript changes stamp on every append; resuming the newest
  // version's parse (incrementalTranscript.ts) is what keeps that cheap.
  describe('resume', () => {
    function resumable() {
      const seen: unknown[] = [];
      let n = 0;
      const parse = async (resume: unknown) => { seen.push(resume); return { parsed: { messages: [user('u1')] }, resume: `r${++n}` }; };
      return { seen, parse };
    }

    it('hands the previous version\'s resume to the next parse of the same epoch', async () => {
      const { seen, parse } = resumable();
      await memoParsedHistory('k', 's1', 10, 'e', parse);
      await memoParsedHistory('k', 's2', 10, 'e', parse);
      await memoParsedHistory('k', 's3', 10, 'e', parse);
      expect(seen).toEqual([undefined, 'r1', 'r2']);
    });

    it('waits for a version still being parsed before resuming from it', async () => {
      const { seen, parse } = resumable();
      const first = memoParsedHistory('k', 's1', 10, 'e', parse);
      const second = memoParsedHistory('k', 's2', 10, 'e', parse);
      await Promise.all([first, second]);
      expect(seen).toEqual([undefined, 'r1']);
    });

    it('starts over when the coordinate epoch changes', async () => {
      const { seen, parse } = resumable();
      await memoParsedHistory('k', 's1', 10, 'e1', parse);
      await memoParsedHistory('k', 's2', 10, 'e2', parse);
      expect(seen).toEqual([undefined, undefined]);
    });

    it('never resumes from a failed parse', async () => {
      const seen: unknown[] = [];
      let fail = true;
      const parse = async (resume: unknown) => {
        seen.push(resume);
        if (fail) throw new Error('boom');
        return { parsed: { messages: [user('u1')] }, resume: 'ok' };
      };
      await expect(memoParsedHistory('k', 's1', 10, 'e', parse)).rejects.toThrow('boom');
      fail = false;
      await memoParsedHistory('k', 's2', 10, 'e', parse);
      expect(seen).toEqual([undefined, undefined]);
    });
  });
});
