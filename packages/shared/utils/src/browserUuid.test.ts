import { expect, it, vi } from 'vitest';
import { browserUuid } from './browserUuid';

it('generates a valid UUID v4 using secure random bytes when HTTP omits randomUUID', () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0xff));
  vi.stubGlobal('crypto', { getRandomValues });
  try {
    expect(browserUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(getRandomValues).toHaveBeenCalledWith(expect.any(Uint8Array));
  } finally {
    vi.unstubAllGlobals();
  }
});
