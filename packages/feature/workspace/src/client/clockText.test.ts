import { describe, expect, it } from 'vitest';
import { clockText, untilNextMinute } from './clockText';

describe('sidebar clock', () => {
  const at = new Date('2026-08-12T16:05:30Z');

  it('shows the 24-hour time and the date of the chosen zone', () => {
    expect(clockText(at, 'UTC', 'en')).toEqual({ time: '16:05', detail: 'Wednesday, August 12, 2026 · UTC' });
    const shanghai = clockText(at, 'Asia/Shanghai', 'zh');
    expect(shanghai.time).toBe('00:05');
    expect(shanghai.detail).toContain('8月13日');
    expect(shanghai.detail).toContain('Asia/Shanghai');
  });

  it("uses this device's zone when none is chosen or the name is unknown", () => {
    const local = clockText(at, '', 'en');
    expect(local.detail).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(clockText(at, 'Not/AZone', 'en')).toEqual(local);
  });

  it('waits for the minute to turn', () => {
    expect(untilNextMinute(at.getTime())).toBe(30_000);
    expect(untilNextMinute(Date.parse('2026-08-12T16:05:00Z'))).toBe(60_000);
  });
});
