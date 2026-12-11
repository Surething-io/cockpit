import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileDiff } from '../fileBrowser/types';

// Minimal single-component hook runner: one persistent useState cell,
// re-rendering until a render-phase update settles (as React does).
const cell = vi.hoisted(() => ({ value: undefined as unknown, dirty: false }));
vi.mock('react', () => ({
  useState: (init: unknown) => {
    if (cell.value === undefined) cell.value = init;
    return [cell.value, (next: unknown) => { cell.value = next; cell.dirty = true; }];
  },
  useCallback: (fn: unknown) => fn,
}));
import { useCompareMdPreview } from './useCompareMdPreview';

// Plain alias: the runner below plays React's role, so the hook rules'
// "only call from a component" check does not apply.
const runHook = useCompareMdPreview;

function render(diff: FileDiff | null) {
  let out: ReturnType<typeof useCompareMdPreview>;
  let passes = 0;
  do {
    cell.dirty = false;
    out = runHook(diff);
    if (++passes > 5) throw new Error('render loop');
  } while (cell.dirty);
  return out;
}

const diff = (filePath: string, newContent: string, isDeleted = false) =>
  ({ filePath, oldContent: '', newContent, isNew: false, isDeleted }) as unknown as FileDiff;

describe('compare-mode Markdown preview', () => {
  beforeEach(() => { cell.value = undefined; });

  it('stays open when the same file is refetched (worktree refresh replaces the diff object)', () => {
    render(diff('a.md', 'v1')).open('a.md');
    const after = render(diff('a.md', 'v2'));
    expect(after.preview).toEqual({ filePath: 'a.md', content: 'v2' });
  });

  it('closes when another file is selected, and does not reopen on return', () => {
    render(diff('a.md', 'v1')).open('a.md');
    expect(render(diff('b.md', 'x')).preview).toBeNull();
    expect(render(diff('a.md', 'v1')).preview).toBeNull();
  });

  it('closes when leaving compare mode', () => {
    render(diff('a.md', 'v1')).open('a.md');
    expect(render(null).preview).toBeNull();
    expect(render(diff('a.md', 'v1')).preview).toBeNull();
  });

  it('shows nothing for a file deleted on the after side', () => {
    render(diff('a.md', 'v1')).open('a.md');
    expect(render(diff('a.md', '', true)).preview).toBeNull();
  });

  it('closes on close()', () => {
    render(diff('a.md', 'v1')).open('a.md');
    render(diff('a.md', 'v1')).close();
    expect(render(diff('a.md', 'v1')).preview).toBeNull();
  });
});
