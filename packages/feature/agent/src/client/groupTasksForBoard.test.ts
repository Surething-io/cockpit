import { describe, expect, it } from 'vitest';
import { groupTasksForBoard } from './ScheduledTasksPanel';
import type { ScheduledTask } from './useScheduledTasks';

const task = (id: string, cwd: string, createdAt: number, extra: Partial<ScheduledTask> = {}) =>
  ({ id, cwd, createdAt, ...extra }) as ScheduledTask;
const layout = (tasks: ScheduledTask[], order = ['/a', '/b']) =>
  groupTasksForBoard(tasks, order).map((g) => [g.cwd, g.items.map((item) => item.id)]);

describe('groupTasksForBoard', () => {
  it('follows the sidebar, puts unopened projects last by path, and sorts by creation inside', () => {
    expect(layout([
      task('z', '/z', 1), task('y', '/y', 2), task('b', '/b', 3), task('a2', '/a', 5), task('a1', '/a', 4),
    ])).toEqual([['/a', ['a1', 'a2']], ['/b', ['b']], ['/y', ['y']], ['/z', ['z']]]);
  });

  it.each<[string, Partial<ScheduledTask>]>([
    ['paused', { paused: true }],
    ['unread', { unread: true, lastFiredAt: 999 }],
    ['completed', { completed: true, lastFiredAt: 999 }],
    ['in flight', { firingSince: 999 }],
    ['re-armed', { nextFireTime: 1 }],
  ])('does not move a row that becomes %s', (_state, change) => {
    const before = [task('a1', '/a', 1, { nextFireTime: 50 }), task('a2', '/a', 2, { nextFireTime: 60 }), task('b', '/b', 3, { nextFireTime: 70 })];
    for (const changed of before) {
      const after = before.map((item) => (item === changed ? { ...item, ...change } : item));
      expect(layout(after)).toEqual(layout(before));
    }
  });
});
