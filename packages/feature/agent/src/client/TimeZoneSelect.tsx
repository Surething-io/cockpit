'use client';

/** Pick a time zone by name or offset: scheduled tasks and the sidebar clock. */
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuSelect } from './MenuSelect';
import { matchRank, offsetQuery, offsetRank } from './menuMatch';

/** "UTC+8", "UTC-3:30", "UTC" — the zone's offset right now (DST may shift it later). */
function utcOffset(zone: string, now = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(now).find(part => part.type === 'timeZoneName')?.value ?? '';
    return name === 'GMT' ? 'UTC+0' : name.replace(/^GMT/, 'UTC');
  } catch {
    return '';
  }
}

/** "UTC+5:30" → 330, for ordering; zones without a known offset sort last. */
function offsetMinutes(offset: string): number {
  const match = /^UTC([+-])(\d{1,2})(?::(\d{2}))?$/.exec(offset);
  if (!match) return Number.POSITIVE_INFINITY;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0));
}

const zoneOption = (zone: string) => {
  const offset = utcOffset(zone);
  return { value: zone, label: offset ? `${offset} ${zone}` : zone, minutes: offsetMinutes(offset) };
};

// "utc+8" / "+0530" pick zones by offset; anything else is the fuzzy name search.
const zoneRank = (option: { label: string; value: string }, query: string) => {
  const offset = offsetQuery(query);
  return offset ? offsetRank(option.label, offset) : matchRank(option.label, query);
};

// Every zone from UTC-12 to UTC+14, offset first in the label so the order
// reads at a glance (name within an offset). Offsets are today's, so a DST
// zone moves one slot with the seasons.

// Memoized: keeps the zone list out of the task message's keystroke renders. ICU versions can
// disagree about aliases, so always include the value the server returned.
export const TimeZoneSelect = memo(function TimeZoneSelect({ value, onChange, emptyLabel }: {
  /** An IANA name, or '' for the default `emptyLabel` describes. */
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string;
}) {
  const { t } = useTranslation();
  const [zones] = useState(() => Array.from(new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]))
    .map(zoneOption)
    .sort((a, b) => a.minutes - b.minutes || a.value.localeCompare(b.value))
    .map(({ value: zone, label }) => ({ value: zone, label })));
  const options = useMemo(() => [
    { value: '', label: emptyLabel },
    ...(value && !zones.some(zone => zone.value === value) ? [zoneOption(value)].map(({ value: zone, label }) => ({ value: zone, label })) : []),
    ...zones,
  ], [emptyLabel, value, zones]);
  return (
    <div className="block text-xs text-muted-foreground mt-3">
      {t('scheduledTasks.timeZone')}
      <MenuSelect value={value} onChange={onChange} options={options} ariaLabel={t('scheduledTasks.timeZone')}
        searchable searchPlaceholder={t('scheduledTasks.searchTimeZone')} rank={zoneRank}
        className="w-full mt-1 px-2 py-1.5 text-sm border border-border rounded bg-card text-foreground" />
    </div>
  );
});
