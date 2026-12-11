import { describe, expect, it } from 'vitest';
import { forgottenItems, type TodoItem } from './piTodo';

const item = (content: string, status: TodoItem['status']): TodoItem => ({ content, status });

describe('forgotten checklist items', () => {
  it('spares the one item in progress when everything else is done', () => {
    expect(forgottenItems([item('a', 'completed'), item('report', 'in_progress')])).toEqual([]);
    expect(forgottenItems([item('report', 'in_progress')])).toEqual([]);
    expect(forgottenItems([item('a', 'completed')])).toEqual([]);
  });

  it('names every open item once anything besides that one is left', () => {
    expect(forgottenItems([item('a', 'completed'), item('b', 'pending')]).map((t) => t.content)).toEqual(['b']);
    expect(forgottenItems([item('a', 'in_progress'), item('b', 'pending')]).map((t) => t.content)).toEqual(['a', 'b']);
    expect(forgottenItems([item('a', 'in_progress'), item('b', 'in_progress')]).map((t) => t.content)).toEqual(['a', 'b']);
  });
});
