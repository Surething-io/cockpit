import { describe, expect, it, vi } from 'vitest';
import type { OverviewItem } from './overview';
import { newsSince } from './overviewNews';

const item = (sessionId: string, o: Partial<OverviewItem> = {}): OverviewItem => ({ kind: 'finished', sessionId, title: '', at: 1, unread: true, ...o });
const ids = (r: { items: OverviewItem[] }) => r.items.map((i) => i.sessionId);

describe('newsSince', () => {
  it('tells everything unseen first, then only what is new', () => {
    const first = newsSince([item('a'), item('b', { kind: 'running', unread: undefined }), item('c', { kind: 'waiting', unread: false })], null);
    expect(ids(first)).toEqual(['a']);
    const same = newsSince([item('a')], first.cursor);
    expect(same).toMatchObject({ items: [], cursor: first.cursor, forgotten: false });
    expect(ids(newsSince([item('a'), item('b')], first.cursor))).toEqual(['b']);
  });

  it('counts the same session ending again, and a second request in one run', () => {
    const { cursor } = newsSince([item('a')], null);
    expect(ids(newsSince([item('a', { at: 2 })], cursor))).toEqual(['a']);
    const ask = (requestId: string) => item('r', { kind: 'waiting', waitingFor: 'ask', unread: undefined, requestId });
    const asked = newsSince([ask('q1')], null);
    expect(newsSince([ask('q1')], asked.cursor).items).toEqual([]);
    expect(newsSince([ask('q2')], asked.cursor).items).toHaveLength(1);
  });

  it('keeps news of a kind not asked for', () => {
    const now = [item('done'), item('bad', { kind: 'failed' })];
    const failed = newsSince(now, null, ['failed']);
    expect(ids(failed)).toEqual(['bad']);
    expect(ids(newsSince(now, failed.cursor))).toEqual(['done']);
  });

  it('repeats rather than misses when the cursor is unknown', () => {
    expect(newsSince([item('a')], 'deadbeef')).toMatchObject({ forgotten: true, items: [{ sessionId: 'a' }] });
  });

  it('knows a cursor another module graph handed out', async () => {
    const { cursor } = newsSince([item('a')], null);
    vi.resetModules();
    const other = await import('./overviewNews');
    expect(other.newsSince).not.toBe(newsSince);
    expect(other.newsSince([item('a')], cursor)).toMatchObject({ items: [], forgotten: false });
  });

  it('never misses, whatever happens between calls (seeded walk)', () => {
    let x = 7;
    const next = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor(x / 65536) % n; };
    const live = new Map<string, OverviewItem>();
    const told = new Set<string>();
    let cursor: string | null = null;
    for (let at = 1; at < 1500; at++) {
      const id = `s${next(6)}`;
      if (next(3)) live.set(id, item(id, { at, kind: next(2) ? 'finished' : 'failed' })); else live.delete(id);
      if (next(4)) continue;
      const kinds = next(2) ? (['failed'] as const) : (['failed', 'finished'] as const);
      const r = newsSince([...live.values()], cursor, kinds);
      cursor = r.cursor;
      const expected = [...live.values()].filter((i) => (kinds as readonly string[]).includes(i.kind) && !told.has(`${i.sessionId}@${i.at}`));
      expect(r.items).toEqual(expected);
      for (const i of r.items) told.add(`${i.sessionId}@${i.at}`);
    }
  });
});
