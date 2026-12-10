import { describe, expect, it } from 'vitest';
import { maskApiKey } from './credentials';

describe('maskApiKey', () => {
  it('keeps the ends and caps the dots, whatever the key length', () => {
    expect(maskApiKey('sk-1234abcd')).toBe('sk-••••abcd');
    const long = `sk-sp-${'x'.repeat(105)}ZXQk`;
    expect(maskApiKey(long)).toBe(`sk-${'•'.repeat(12)}ZXQk`);
    expect(maskApiKey('short')).toBe('•••••');
    expect(maskApiKey('')).toBe('');
  });
});
