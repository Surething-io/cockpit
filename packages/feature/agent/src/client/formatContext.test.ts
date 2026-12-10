import { describe, expect, it } from 'vitest';
import { formatContext } from './EngineConfigPicker';

describe('formatContext', () => {
  it('prints sizes the way each provider writes them, binary or decimal', () => {
    expect(formatContext(1024000)).toBe('1024K'); // Ark's "1024K"
    expect(formatContext(1000000)).toBe('1M'); // DeepSeek / GLM
    expect(formatContext(1048576)).toBe('1M'); // Kimi
    expect(formatContext(262144)).toBe('256K');
    expect(formatContext(384000)).toBe('384K');
    expect(formatContext(256000)).toBe('256K');
    expect(formatContext(131072)).toBe('128K');
    expect(formatContext(0)).toBeNull();
    expect(formatContext(undefined)).toBeNull();
  });
});
