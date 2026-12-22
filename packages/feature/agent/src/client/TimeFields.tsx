'use client';

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { MenuSelect } from './MenuSelect';

/** A 24-hour wall time, as stored in activeFrom / activeTo. */
export const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** "9:00" / "900" / "0900" → "09:00"; anything else is returned as typed. */
function normalizeTime(raw: string): string {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(raw.trim());
  if (!match) return raw.trim();
  const time = `${match[1].padStart(2, '0')}:${match[2]}`;
  return validTime(time) ? time : raw.trim();
}

/**
 * HH:mm in a plain text field rather than <input type="time">, whose picker
 * and 12/24-hour display follow the OS instead of the app.
 */
export function TimeField({ value, onChange, className = '', ariaLabel }: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const { t } = useTranslation();
  const invalid = !validTime(value);
  return (
    <input type="text" inputMode="numeric" placeholder="09:00" maxLength={5} aria-label={ariaLabel}
      aria-invalid={invalid} title={invalid ? t('scheduledTasks.timeFormat') : undefined}
      value={value} onChange={e => onChange(e.target.value.replace(/[^\d:]/g, ''))}
      onBlur={e => onChange(normalizeTime(e.target.value))}
      className={`${className} font-mono ${invalid ? 'border-destructive' : ''}`} />
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * A "YYYY-MM-DDTHH:mm" local time (the shape the popover already stores), or ''
 * for "start now": a date menu over the next 31 days plus a TimeField.
 */
export function DateTimeField({ value, onChange, className = '' }: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const [date = '', time = ''] = value ? value.split('T') : [];
  const options = useMemo(() => {
    const days: string[] = [];
    const day = new Date();
    for (let i = 0; i < 31; i++, day.setDate(day.getDate() + 1)) days.push(localDate(day));
    // An existing start outside the window stays selectable as itself.
    if (date && !days.includes(date)) days.unshift(date);
    const format = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', weekday: 'short' });
    return [
      { value: '', label: t('scheduledTasks.startNow') },
      ...days.map(d => ({ value: d, label: format.format(new Date(`${d}T00:00`)) })),
    ];
  }, [date, i18n.language, t]);
  return (
    <div className="flex items-center gap-1">
      <MenuSelect value={date} options={options} ariaLabel={t('scheduledTasks.startAt')}
        className={`flex-1 min-w-0 ${className}`}
        onChange={d => onChange(d ? `${d}T${time || '09:00'}` : '')} />
      {date && <TimeField value={time} ariaLabel={t('scheduledTasks.startAt')} className={`w-20 ${className}`}
        onChange={tm => onChange(`${date}T${tm}`)} />}
    </div>
  );
}
