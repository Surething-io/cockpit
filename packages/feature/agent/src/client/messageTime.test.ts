import { describe, expect, it } from 'vitest';
import { formatMessageRowTime, formatMessageTime } from './messageTime';

const at = '2026-08-12T16:05:00Z';

describe('message time', () => {
  it('shows one instant in the chosen zone, across the date line if need be', () => {
    expect(formatMessageTime(at, 'en', 'UTC')).toBe('Aug 12, 16:05');
    expect(formatMessageTime(at, 'en', 'Asia/Shanghai')).toBe('Aug 13, 00:05');
    expect(formatMessageTime(at, 'zh', 'Asia/Shanghai')).toBe('8月13日 00:05');
  });

  it("uses this device's zone when none is set or the name is unknown", () => {
    const device = formatMessageTime(at, 'en', Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(formatMessageTime(at, 'en', '')).toBe(device);
    expect(formatMessageTime(at, 'en', 'Not/AZone')).toBe(device);
  });

  it('is empty for an unreadable timestamp', () => {
    expect(formatMessageTime('nope', 'en', 'UTC')).toBe('');
    expect(formatMessageRowTime('nope', 'UTC')).toBe('');
  });

  it('decides "today" in the shown zone, not the device one', () => {
    const now = new Date('2026-08-12T23:00:00Z');
    expect(formatMessageRowTime('2026-08-12T01:00:00Z', 'UTC', now)).toBe('01:00');
    // In Shanghai `now` is already the 13th.
    expect(formatMessageRowTime('2026-08-12T01:00:00Z', 'Asia/Shanghai', now)).toBe('08/12 09:00');
    expect(formatMessageRowTime(at, 'Asia/Shanghai', now)).toBe('00:05');
  });
});
