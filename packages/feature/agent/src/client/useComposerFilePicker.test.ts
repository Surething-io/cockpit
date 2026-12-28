import type { KeyboardEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { handleComposerFileShortcut, insertComposerPath } from './useComposerFilePicker';

function key(overrides: Record<string, unknown> = {}) {
  return {
    key: 'p', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
    defaultPrevented: false, nativeEvent: {},
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...overrides,
  } as unknown as KeyboardEvent;
}

describe('composer file picker shortcut', () => {
  it.each([{ ctrlKey: true }, { ctrlKey: false, metaKey: true }])('consumes the shortcut when it opens the picker (%j)', (modifiers) => {
    const e = key(modifiers);
    const open = vi.fn(() => true);
    expect(handleComposerFileShortcut(e, open)).toBe(true);
    expect(open).toHaveBeenCalledOnce();
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(e.stopPropagation).toHaveBeenCalledOnce();
  });

  it('leaves the document shortcut alone when no project picker can open', () => {
    const e = key();
    expect(handleComposerFileShortcut(e, () => false)).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });

  it.each([
    { key: '@' }, { shiftKey: true }, { altKey: true }, { ctrlKey: false },
    { defaultPrevented: true }, { nativeEvent: { isComposing: true } }, { nativeEvent: { keyCode: 229 } },
  ])('does not consume other keys or IME input (%j)', (overrides) => {
    const open = vi.fn(() => true);
    expect(handleComposerFileShortcut(key(overrides), open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('inserting a project-relative path', () => {
  it('replaces the selected range and preserves the rest of the draft', () => {
    const before = 'Check ';
    const path = 'src/app/api/chat/route.ts';
    expect(insertComposerPath('Check old.ts for errors', 6, 12, path)).toEqual({
      text: `Check ${path} for errors`, caret: before.length + path.length,
    });
  });

  it('inserts at a collapsed caret with enough spacing', () => {
    expect(insertComposerPath('Checkthis', 5, 5, 'README.md')).toEqual({
      text: 'Check README.md this', caret: 'Check README.md'.length,
    });
  });

  it.each(['@bot', '!build'])('does not turn a filename into a command (%s)', (path) => {
    expect(insertComposerPath('', 0, 0, path)).toEqual({ text: `./${path}`, caret: path.length + 2 });
  });
});
