/**
 * How message times read. Pure: the stored timestamp is never touched, only the
 * zone it is shown in. `timeZone` is an IANA name, or '' for this device's; a
 * name this browser does not know falls back to that too.
 */

// Cached because constructing a DateTimeFormat is the expensive half of
// formatting, and a long transcript formats one per bubble.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(kind: string, locale: string, timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${kind}|${locale}|${timeZone}`;
  let fmt = formatters.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone: timeZone || undefined });
    } catch {
      fmt = new Intl.DateTimeFormat(locale, options);
    }
    formatters.set(key, fmt);
  }
  return fmt;
}

/**
 * A bubble's stamp: "8月12日 23:48" in Chinese and "Aug 12, 23:48" in English.
 * Both come out of the SAME option set — the locale supplies its own date
 * convention, which is why this is Intl rather than a hand-assembled
 * `MM-DD HH:mm` that was Chinese and English at once by being neither.
 *
 * h23 is pinned on purpose: en-US would otherwise render "11:48 PM", and these
 * stamps are read as a log of when turns happened, where a 24h clock sorts and
 * scans without the reader parsing an AM/PM suffix.
 */
export function formatMessageTime(timestamp: string | number | Date, locale: string, timeZone: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return formatter('bubble', locale, timeZone, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
}

/** A row in the user-message list: the time alone for today (in the shown zone), else date and time. */
export function formatMessageRowTime(timestamp: string, timeZone: string, now: Date = new Date()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const day = formatter('day', 'zh-CN', timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const isToday = day.format(date) === day.format(now);
  return isToday
    ? formatter('rowToday', 'zh-CN', timeZone, { hour: '2-digit', minute: '2-digit' }).format(date)
    : formatter('row', 'zh-CN', timeZone, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date);
}
