import { beforeEach, describe, expect, it } from 'vitest';
import { clearParsedHistory, memoParsedHistory } from './parsedHistoryCache';
import type { ChatMessage } from './api/session/transcriptParsers';

const user = (id: string): ChatMessage => ({ id, role: 'user', content: id });

function counter(messages: ChatMessage[] = [user('u1')]) {
  const state = { calls: 0 };
  const parse = async () => { state.calls++; return { messages }; };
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
      return { messages: [user('u1')] };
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
});
