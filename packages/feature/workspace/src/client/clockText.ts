/** The sidebar clock's words. Pure: SidebarClock ticks and draws. */

export interface ClockText {
  /** `14:35` */
  time: string;
  /** Full date, weekday and zone, for the tooltip. */
  detail: string;
}

/** `timeZone` is an IANA name, or '' for this device's. A name this browser does not know falls back to that too. */
export function clockText(now: Date, timeZone: string, locale: string): ClockText {
  try {
    return textIn(now, timeZone || undefined, locale);
  } catch {
    return textIn(now, undefined, locale);
  }
}

function textIn(now: Date, timeZone: string | undefined, locale: string): ClockText {
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const date = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'full' });
  return { time: time.format(now), detail: `${date.format(now)} · ${time.resolvedOptions().timeZone}` };
}

/** How long until the minute turns: every zone in use is whole minutes from UTC. */
export const untilNextMinute = (now: number): number => 60_000 - (now % 60_000);
