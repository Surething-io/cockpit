import { describe, expect, it } from 'vitest';
import { acceptQueueView } from './useSessionQueue';
import type { ChatQueueView } from './effect/agentClient';

const view = (sessionId: string, revision: number, aliases: string[] = []): ChatQueueView => ({ sessionId, aliases, cwd: '/p', revision, items: [], paused: null });

describe('queue views only move forward (contract C)', () => {
  it('whatever order GET answers, POST answers and pushes arrive in, the newest view wins', () => {
    let seed = 7;
    const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let round = 0; round < 500; round++) {
      const arrivals = Array.from({ length: 2 + Math.floor(random() * 8) }, () => view('S', 1 + Math.floor(random() * 20)));
      let current: ChatQueueView | null = null;
      for (const incoming of arrivals) if (acceptQueueView(current, incoming, 'S')) current = incoming;
      expect(current!.revision).toBe(Math.max(...arrivals.map((v) => v.revision)));
    }
  });

  it('another session\'s view is never adopted; switching sessions takes the new one', () => {
    expect(acceptQueueView(view('S', 5), view('T', 9), 'S')).toBe(false);
    expect(acceptQueueView(view('S', 5), view('T', 1), 'T')).toBe(true);
    expect(acceptQueueView(null, view('S', 0), 'S')).toBe(true);
  });
});

describe('a window follows its queue by every key the session ever had (contract D)', () => {
  it('a window still holding the provisional key adopts the views of the session it became', () => {
    expect(acceptQueueView(null, view('S', 3, ['run-1']), 'run-1')).toBe(true);
    expect(acceptQueueView(view('run-1', 2), view('S', 3, ['run-1']), 'run-1')).toBe(true);
    expect(acceptQueueView(null, view('S', 3, ['run-2']), 'run-1')).toBe(false);
  });

  it('views under either key of one session still only move forward', () => {
    let seed = 11;
    const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let round = 0; round < 500; round++) {
      const arrivals = Array.from({ length: 2 + Math.floor(random() * 8) }, () => {
        const revision = 1 + Math.floor(random() * 20);
        return random() < 0.5 ? view('run-1', revision) : view('S', revision, ['run-1']);
      });
      for (const key of ['run-1', 'S']) {
        const relevant = arrivals.filter((v) => v.sessionId === key || v.aliases.includes(key));
        if (relevant.length === 0) continue;
        let current: ChatQueueView | null = null;
        for (const incoming of arrivals) if (acceptQueueView(current, incoming, key)) current = incoming;
        expect(current!.revision).toBe(Math.max(...relevant.map((v) => v.revision)));
      }
    }
  });
});
