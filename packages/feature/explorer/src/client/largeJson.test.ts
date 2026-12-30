import { describe, it, expect } from 'vitest';
import { formatAsHumanReadable, formatLargeJson, MAX_READABLE_JSON_VALUES } from './toolCallUtils';

const over = MAX_READABLE_JSON_VALUES + 1;
const shapes: Record<string, unknown> = {
  'array of scalars': Array.from({ length: over }, (_, i) => i),
  'array of records': Array.from({ length: over }, (_, i) => ({ id: i, name: `n "${i}"`, tags: [], none: null })),
  'wide object': Object.fromEntries(Array.from({ length: over }, (_, i) => [`key ${i}`, i % 2 === 0])),
  'nested mix': { a: { b: Array.from({ length: over }, (_, i) => [i, [i, { x: 'line\nbreak' }]]) }, empty: {} },
};

describe('large JSON preview', () => {
  for (const [name, value] of Object.entries(shapes)) {
    it(`formats an over-budget ${name} as text without changing its data`, () => {
      const source = JSON.stringify(value);
      const text = formatLargeJson(source);
      expect(JSON.parse(text!)).toEqual(value);
      // Every host of the shared formatter gets text, never an element tree.
      expect(formatAsHumanReadable(source)).toBe(text);
    });
  }

  it('packs scalars instead of giving each one a line', () => {
    const lines = formatLargeJson(JSON.stringify(shapes['array of scalars']))!.split('\n');
    expect(lines.length).toBeLessThan(over / 10);
    expect(Math.max(...lines.map(l => l.length))).toBeLessThanOrEqual(103);
  });

  it('keeps the readable tree for a big file that holds few values', () => {
    const source = JSON.stringify({ text: 'x'.repeat(MAX_READABLE_JSON_VALUES * 3) });
    expect(formatLargeJson(source)).toBeNull();
    expect(typeof formatAsHumanReadable(source)).toBe('object');
  });

  it('leaves invalid JSON to the raw fallback', () => {
    const source = '['.concat('1,'.repeat(over));
    expect(formatLargeJson(source)).toBeNull();
    expect(formatAsHumanReadable(source)).toBe(source);
  });
});
