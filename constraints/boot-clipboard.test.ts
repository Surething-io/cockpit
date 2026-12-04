import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const boot = readFileSync(new URL('../public/boot.js', import.meta.url), 'utf8');

function installClipboard(execCommand: () => boolean, native?: { writeText: (text: string) => Promise<void> }) {
  const activeElement = { isConnected: true, focus: vi.fn() };
  const range = {};
  const selection = {
    rangeCount: 1, getRangeAt: () => ({ cloneRange: () => range }),
    removeAllRanges: vi.fn(), addRange: vi.fn(),
  };
  const field = { value: '', style: {}, focus: vi.fn(), select: vi.fn(), setSelectionRange: vi.fn(), remove: vi.fn() };
  const document = {
    activeElement, documentElement: { classList: { add: vi.fn() } },
    createElement: () => field, body: { appendChild: vi.fn() }, execCommand,
  };
  const window = { location: { pathname: '/' }, matchMedia: () => ({ matches: false }), getSelection: () => selection };
  const navigator = native ? { clipboard: native } : {};
  runInNewContext(boot, { navigator, document, window, localStorage: { getItem: () => null } });
  return { clipboard: (navigator as { clipboard: NonNullable<typeof native> }).clipboard, field, activeElement, selection, range };
}

it('copies the complete text and restores focus and selection on an HTTP page', async () => {
  const command = vi.fn(() => true);
  const { clipboard, field, activeElement, selection, range } = installClipboard(command);
  await clipboard.writeText('first\nsecond');
  expect(field.value).toBe('first\nsecond');
  expect(field.setSelectionRange).toHaveBeenCalledWith(0, 12);
  expect(command).toHaveBeenCalledWith('copy');
  expect(field.remove).toHaveBeenCalledOnce();
  expect(activeElement.focus).toHaveBeenCalledOnce();
  expect(selection.addRange).toHaveBeenCalledWith(range);
});

it('reports a rejected copy and still cleans up a thrown browser error', async () => {
  const denied = installClipboard(() => false);
  await expect(denied.clipboard.writeText('text')).rejects.toThrow('Copy command was rejected');
  expect(denied.field.remove).toHaveBeenCalledOnce();

  const thrown = installClipboard(() => { throw new Error('Copy unavailable'); });
  await expect(thrown.clipboard.writeText('text')).rejects.toThrow('Copy unavailable');
  expect(thrown.field.remove).toHaveBeenCalledOnce();
  expect(thrown.activeElement.focus).toHaveBeenCalledOnce();
});

it('keeps the native clipboard on secure pages', () => {
  const native = { writeText: vi.fn() };
  expect(installClipboard(() => false, native).clipboard).toBe(native);
});
