'use client';

import { memo, useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, MessageSquareOff } from 'lucide-react';
import i18n from '@cockpit/shared-i18n';
import { modKey } from '@cockpit/shared-utils';
import { useCommandAutocomplete, CommandAutocompleteMenu } from './commandAutocomplete';
import { CommandTextarea } from './CommandTextarea';
import { MenuSelect } from './MenuSelect';
import { matchRank, offsetQuery, offsetRank } from './menuMatch';
import { OptionToggle } from './OptionToggle';
import { EngineModelFields } from './EngineModelFields';
import { supportsIndependentTask } from '../shared/independentTask';
import { DateTimeField, TimeField, validTime } from './TimeFields';
import { validTaskCron } from '../shared/taskSchedule';
import { splitMinutes, toMinutes, type DurationUnit } from './scheduleDuration';

// Convert cron expression to human-readable description
function describeCron(expr: string): string | null {
  const t = i18n.t;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, month, dow] = parts;

  const dowNames: Record<string, string> = {
    '0': t('cron.dowSun'), '1': t('cron.dowMon'), '2': t('cron.dowTue'),
    '3': t('cron.dowWed'), '4': t('cron.dowThu'), '5': t('cron.dowFri'), '6': t('cron.dowSat')
  };
  const monthNames: Record<string, string> = {
    '1': `1${t('cron.monthPrefix')}`, '2': `2${t('cron.monthPrefix')}`, '3': `3${t('cron.monthPrefix')}`,
    '4': `4${t('cron.monthPrefix')}`, '5': `5${t('cron.monthPrefix')}`, '6': `6${t('cron.monthPrefix')}`,
    '7': `7${t('cron.monthPrefix')}`, '8': `8${t('cron.monthPrefix')}`, '9': `9${t('cron.monthPrefix')}`,
    '10': `10${t('cron.monthPrefix')}`, '11': `11${t('cron.monthPrefix')}`, '12': `12${t('cron.monthPrefix')}`
  };

  try {
    // Time part
    let timeStr = '';
    if (min.includes('/') || hour.includes('/')) {
      if (hour === '*' && min.includes('/')) {
        return t('cron.everyNMinutes', { n: min.split('/')[1] });
      }
      if (min === '0' && hour.includes('/')) {
        return t('cron.everyNHours', { n: hour.split('/')[1] });
      }
      return null; // Complex patterns are not handled
    }
    const h = parseInt(hour, 10);
    const m = parseInt(min, 10);
    if (isNaN(h) && hour !== '*') return null;
    if (isNaN(m) && min !== '*') return null;
    if (hour === '*' && min === '*') {
      timeStr = t('cron.everyMinute');
    } else if (hour === '*') {
      timeStr = t('cron.everyHourAtMin', { m });
    } else if (min === '*') {
      timeStr = t('cron.hourlyEveryMin', { h });
    } else {
      timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    // Date part
    const parts2: string[] = [];

    // Month
    if (month !== '*') {
      const months = month.split(',').map(m => monthNames[m] || `${m}${t('cron.monthPrefix')}`);
      parts2.push(months.join(', '));
    }

    // Day of month
    if (dom !== '*') {
      if (dom.includes('-')) {
        const [a, b] = dom.split('-');
        parts2.push(t('cron.dayRange', { a, b }));
      } else if (dom.includes(',')) {
        parts2.push(dom.split(',').map(d => `${d}${t('cron.dayOfMonth')}`).join(', '));
      } else {
        parts2.push(`${dom}${t('cron.dayOfMonth')}`);
      }
    }

    // Day of week
    if (dow !== '*') {
      if (dow === '1-5') {
        parts2.push(t('cron.weekdays'));
      } else if (dow === '0,6' || dow === '6,0') {
        parts2.push(t('cron.weekends'));
      } else {
        const days = dow.split(',').map(d => {
          if (d.includes('-')) {
            const [a, b] = d.split('-');
            return t('cron.weekdayRange', { a: dowNames[a] || a, b: dowNames[b] || b });
          }
          return `${t('cron.weekdayPrefix')}${dowNames[d] || d}`;
        });
        parts2.push(days.join(', '));
      }
    }

    if (parts2.length === 0 && dom === '*' && month === '*' && dow === '*') {
      return t('cron.daily', { time: timeStr });
    }

    return `${parts2.join(' ')} ${timeStr}`;
  } catch {
    return null;
  }
}

export interface TaskParams {
  /** Mutually exclusive with taskFile; the unused one is sent empty so the server clears it. */
  message: string;
  taskFile?: string;
  type: 'once' | 'interval' | 'cron';
  delayMinutes?: number;
  intervalMinutes?: number;
  activeFrom?: string;
  activeTo?: string;
  startAt?: number | null;
  cron?: string;
  timeZone?: string;
  /** Only for a task with a session of its own (see `runner`). */
  engine?: string;
  model?: string;
  noHistory?: boolean;
}

/** Who runs a task with a session of its own, and whether its runs see earlier turns. */
export interface TaskRunner {
  engine: string;
  model: string;
  noHistory: boolean;
}

interface ScheduleTaskPopoverProps {
  onClose: () => void;
  /** The caller positions the popover itself (e.g. a fixed portal) instead of
   *  it floating above its parent. Edit mode is always unanchored. */
  unanchored?: boolean;
  /** Laid out inside a pane (the Tasks board's Settings tab) rather than floating:
   *  no frame or title, no close on an outside click, and the pane scrolls. */
  embedded?: boolean;
  onCreate: (params: TaskParams) => void;
  /** Edit mode: pass in existing task data */
  editTask?: TaskParams & { id: string };
  onUpdate?: (id: string, params: TaskParams) => void;
  /**
   * The session's "No history context" toggle, edited here too. Creating a task
   * that starts a session of its own also picks that session's engine and
   * model; editing never does — they are the session's, and change with it.
   */
  runner?: TaskRunner;
  /** Create mode: open on the task-file source with this file filled in. */
  initialTaskFile?: string;
}

// Quick presets - labels are i18n keys, resolved at render time
const PRESETS = {
  once: [
    { labelKey: 'scheduledTasks.5minLater', value: 5 },
    { labelKey: 'scheduledTasks.15minLater', value: 15 },
    { labelKey: 'scheduledTasks.30minLater', value: 30 },
    { labelKey: 'scheduledTasks.1hourLater', value: 60 },
    { labelKey: 'scheduledTasks.3hoursLater', value: 180 },
    { labelKey: 'scheduledTasks.6hoursLater', value: 360 },
    { labelKey: 'scheduledTasks.1dayLater', value: 1440 },
    { labelKey: 'scheduledTasks.3daysLater', value: 4320 },
  ],
  interval: [
    { labelKey: 'scheduledTasks.every15min', value: 15 },
    { labelKey: 'scheduledTasks.every30min', value: 30 },
    { labelKey: 'scheduledTasks.every1hour', value: 60 },
    { labelKey: 'scheduledTasks.every2hours', value: 120 },
    { labelKey: 'scheduledTasks.every6hours', value: 360 },
    { labelKey: 'scheduledTasks.every12hours', value: 720 },
    { labelKey: 'scheduledTasks.everyDay', value: 1440 },
  ],
  cron: [
    { labelKey: 'scheduledTasks.daily9am', value: '0 9 * * *' },
    { labelKey: 'scheduledTasks.daily6pm', value: '0 18 * * *' },
    { labelKey: 'scheduledTasks.weeklyMon9am', value: '0 9 * * 1' },
    { labelKey: 'scheduledTasks.monthly1st9am', value: '0 9 1 * *' },
  ],
};

type TaskType = 'once' | 'interval' | 'cron';

const DURATION_UNITS: DurationUnit[] = ['minute', 'hour', 'day'];

/** epoch ms -> the "YYYY-MM-DDTHH:mm" local string DateTimeField expects. */
function toLocalInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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

// Keep the zone list out of message keystroke renders. ICU versions can
// disagree about aliases, so always include the value the server returned.
export const CronTimeZone = memo(function CronTimeZone({ value, onChange }: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [zones] = useState(() => Array.from(new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]))
    .map(zoneOption)
    .sort((a, b) => a.minutes - b.minutes || a.value.localeCompare(b.value))
    .map(({ value: zone, label }) => ({ value: zone, label })));
  const options = useMemo(() => [
    { value: '', label: t('scheduledTasks.serverTimeZone') },
    ...(value && !zones.some(zone => zone.value === value) ? [zoneOption(value)].map(({ value: zone, label }) => ({ value: zone, label })) : []),
    ...zones,
  ], [t, value, zones]);
  return (
    <div className="block text-xs text-muted-foreground mt-3">
      {t('scheduledTasks.timeZone')}
      <MenuSelect value={value} onChange={onChange} options={options} ariaLabel={t('scheduledTasks.timeZone')}
        searchable searchPlaceholder={t('scheduledTasks.searchTimeZone')} rank={zoneRank}
        className="w-full mt-1 px-2 py-1.5 text-sm border border-border rounded bg-card text-foreground" />
    </div>
  );
});

export function ScheduleTaskPopover({ onClose, unanchored, embedded, onCreate, editTask, onUpdate, runner: initialRunner, initialTaskFile }: ScheduleTaskPopoverProps) {
  const [runner, setRunner] = useState(initialRunner);
  const { t } = useTranslation();
  const isEdit = !!editTask;
  const [type, setType] = useState<TaskType>(editTask?.type || 'once');
  const [message, setMessage] = useState(editTask?.message || '');
  // Source mode is mutually exclusive: type a message, or point at a file the agent
  // reads at fire time. Both values are kept in state while the dialog is open so
  // toggling back and forth doesn't lose what was already typed.
  const [source, setSource] = useState<'message' | 'file'>(editTask?.taskFile || initialTaskFile ? 'file' : 'message');
  const [taskFile, setTaskFile] = useState(editTask?.taskFile || initialTaskFile || '');
  // Custom amount + unit; an edited task opens in the largest unit that fits evenly.
  const [initialAmount] = useState(() => {
    const minutes = editTask?.delayMinutes || editTask?.intervalMinutes;
    return minutes ? splitMinutes(minutes) : null;
  });
  const [customAmount, setCustomAmount] = useState(initialAmount ? String(initialAmount.value) : '');
  const [customUnit, setCustomUnit] = useState<DurationUnit>(initialAmount?.unit ?? 'minute');
  const [timeZone, setTimeZone] = useState(editTask?.timeZone || '');
  const [customCron, setCustomCron] = useState(editTask?.cron || '');
  const [activeFrom, setActiveFrom] = useState(editTask?.activeFrom || '09:00');
  const [activeTo, setActiveTo] = useState(editTask?.activeTo || '18:00');
  // Optional first fire for interval tasks; empty = start from now.
  const [startAtInput, setStartAtInput] = useState(editTask?.startAt ? toLocalInputValue(editTask.startAt) : '');
  const [useTimeRange, setUseTimeRange] = useState(!!(editTask?.activeFrom && editTask?.activeTo));
  const [selectedPreset, setSelectedPreset] = useState<number | string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  // Same `/` `@` autocomplete as the chat composer. Meaningful here because the
  // dispatcher runs the task message through resolveCommandPrompt too — a
  // scheduled `/qa ...` expands exactly like a typed one.
  const commandAutocomplete = useCommandAutocomplete({
    value: message,
    onChange: setMessage,
    textareaRef: messageRef,
  });

  // Auto-focus
  useEffect(() => {
    messageRef.current?.focus();
  }, []);

  // Close on outside click
  useEffect(() => {
    if (embedded) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose, embedded]);

  const handleSubmit = useCallback(async () => {
    // Send both keys every time, one of them empty: the server treats a blank as
    // "clear this", which is how switching an existing task between the two modes
    // drops the value it used to run on.
    const isFile = source === 'file';
    const sourceFields = isFile
      ? { message: '', taskFile: taskFile.trim() }
      : { message: message.trim(), taskFile: '' };
    if (isFile ? !sourceFields.taskFile : !sourceFields.message) return;

    let params: TaskParams | null = null;

    if (type === 'once') {
      const minutes = selectedPreset as number || toMinutes(customAmount, customUnit);
      if (!minutes || minutes <= 0) return;
      params = { ...sourceFields, type: 'once', delayMinutes: minutes };
    } else if (type === 'interval') {
      const minutes = selectedPreset as number || toMinutes(customAmount, customUnit);
      if (!minutes || minutes <= 0) return;
      params = {
        ...sourceFields,
        type: 'interval',
        intervalMinutes: minutes,
        // null (not omitted) so an edit that empties the field clears the stored value.
        startAt: startAtInput ? new Date(startAtInput).getTime() : null,
        ...(useTimeRange ? { activeFrom, activeTo } : {}),
      };
    } else if (type === 'cron') {
      const cron = (selectedPreset as string) || customCron.trim();
      if (!validTaskCron(cron)) return;
      params = { ...sourceFields, type: 'cron', cron, timeZone };
    }

    if (!params) return;
    // The toggle only exists on engines that honor it; elsewhere it stays as it was.
    if (runner) {
      params = {
        ...params,
        ...(!isEdit && { engine: runner.engine, model: runner.model || undefined }),
        // On edit, only a change: the toggle is the session's, and re-sending the value
        // this form opened with would overwrite one changed since (chat, CLI).
        ...(supportsIndependentTask(runner.engine) && (!isEdit || runner.noHistory !== initialRunner?.noHistory)
          ? { noHistory: runner.noHistory } : {}),
      };
    }

    if (isEdit && editTask && onUpdate) {
      onUpdate(editTask.id, params);
    } else {
      onCreate(params);
    }

    onClose();
  }, [message, source, taskFile, type, selectedPreset, customAmount, customUnit, customCron, timeZone, startAtInput, useTimeRange, activeFrom, activeTo, onCreate, onClose, isEdit, editTask, onUpdate, runner, initialRunner?.noHistory]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The command menu (when open) already swallowed Escape / Enter / arrows via
    // stopPropagation in its own textarea handler, so anything reaching this
    // root-level handler is genuinely meant for the dialog.
    if (e.key === 'Escape') {
      // Claimed, so a board hosting the embedded form does not also close on it.
      e.preventDefault();
      onClose();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      if (isValid()) handleSubmit();
    }
  };

  const isValid = () => {
    if (source === 'file' ? !taskFile.trim() : !message.trim()) return false;
    if (type === 'interval' && useTimeRange && !(validTime(activeFrom) && validTime(activeTo))) return false;
    if (type === 'interval' && startAtInput && !validTime(startAtInput.split('T')[1] ?? '')) return false;
    if (type === 'once' || type === 'interval') {
      return !!(selectedPreset || toMinutes(customAmount, customUnit) > 0);
    }
    if (type === 'cron') {
      return validTaskCron(String(selectedPreset || customCron));
    }
    return false;
  };

  return (
    <div
      ref={popoverRef}
      className={embedded ? 'w-full max-w-xl' : `w-[28rem] max-w-[calc(100vw-1.5rem)] bg-popover border border-border rounded-lg shadow-lv2 z-50 ${isEdit || unanchored ? '' : 'absolute bottom-full left-0 mb-2'}`}
      onKeyDown={handleKeyDown}
    >
      {!embedded && (
        <div className="px-3 py-2 border-b border-border bg-muted/50 rounded-t-lg">
          <span className="text-sm font-medium">{t(isEdit ? 'scheduledTasks.editTask' : 'scheduledTasks.createTask')}</span>
        </div>
      )}

      <div className={embedded ? 'space-y-4' : 'p-4 space-y-4 max-h-[min(52rem,calc(100dvh-3rem))] overflow-y-auto'}>
        {/* Task source — message or file, never both */}
        {runner && (
          <div className="space-y-2 text-xs text-muted-foreground">
            {/* Engine and model are the session's. Only a task that is about to
                start one of its own picks them; an existing task follows its
                session (change the session to change them). */}
            {!isEdit && (
              <EngineModelFields engine={runner.engine} model={runner.model}
                change={next => setRunner({ ...runner, ...next })} />
            )}
            {supportsIndependentTask(runner.engine) && (
              <OptionToggle testId="schedule-no-history" icon={MessageSquareOff} label={t('chat.noHistory')}
                description={t('chat.noHistoryDesc')} checked={runner.noHistory}
                onChange={noHistory => setRunner({ ...runner, noHistory })} />
            )}
          </div>
        )}

        <div>
          <div className="flex gap-1 mb-1.5">
            {(['message', 'file'] as const).map((src) => (
              <button
                key={src}
                onClick={() => setSource(src)}
                className={`px-2 py-1 text-xs rounded transition-colors ${
                  source === src
                    ? 'bg-brand text-white'
                    : 'bg-muted text-muted-foreground hover:text-foreground'
                }`}
              >
                {src === 'message' ? t('scheduledTasks.sendMessage') : t('scheduledTasks.taskFile')}
              </button>
            ))}
          </div>
          {source === 'message' ? (
            <div className="relative">
              <CommandTextarea
                textareaRef={messageRef}
                matchLine={commandAutocomplete.matchLine}
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  commandAutocomplete.trackCaret(e.target);
                }}
                onSelect={(e) => commandAutocomplete.trackCaret(e.currentTarget)}
                onKeyDown={(e) => { commandAutocomplete.handleKeyDown(e); }}
                placeholder={t('scheduledTasks.messagePlaceholder')}
                rows={5}
                boxClassName="px-2 py-1.5 text-sm border border-border rounded"
                colorClassName="bg-card text-foreground"
                className="focus:outline-none focus:ring-1 focus:ring-ring resize-y min-h-[6rem]"
              />
              {/* Opens downward: the textarea sits at the top of the dialog, so
                  there is no room above it. */}
              <CommandAutocompleteMenu
                ac={commandAutocomplete}
                className="absolute top-full left-0 right-0 mt-1 max-h-48 z-10"
              />
            </div>
          ) : (
            <>
              <input
                type="text"
                value={taskFile}
                onChange={(e) => setTaskFile(e.target.value)}
                placeholder={t('scheduledTasks.taskFilePlaceholder')}
                className="w-full px-2 py-1.5 text-sm font-mono border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
              <p className="text-xs text-muted-foreground mt-1">{t('scheduledTasks.taskFileHint')}</p>
            </>
          )}
        </div>

        {/* Type selection */}
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">{t('scheduledTasks.type')}</label>
          <div className="flex gap-1">
            {(['once', 'interval', 'cron'] as const).map((tp) => (
              <button
                key={tp}
                onClick={() => { setType(tp); setSelectedPreset(null); setCustomAmount(''); setCustomUnit('minute'); setCustomCron(''); }}
                className={`flex-1 px-2 py-1 text-xs rounded transition-colors ${
                  type === tp
                    ? 'bg-brand text-white'
                    : 'bg-muted text-muted-foreground hover:text-foreground'
                }`}
              >
                {tp === 'once' ? t('scheduledTasks.once') : tp === 'interval' ? t('scheduledTasks.interval') : 'Cron'}
              </button>
            ))}
          </div>
        </div>

        {/* Quick presets */}
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">{t('scheduledTasks.quickSelect')}</label>
          <div className="grid grid-cols-2 gap-1">
            {PRESETS[type].map((preset) => (
              <button
                key={preset.labelKey}
                onClick={() => {
                  setSelectedPreset(preset.value);
                  if (type === 'cron') {
                    setCustomCron(String(preset.value));
                  } else {
                    const { value, unit } = splitMinutes(preset.value as number);
                    setCustomAmount(String(value));
                    setCustomUnit(unit);
                  }
                }}
                className={`px-2 py-1 text-xs rounded border transition-colors ${
                  selectedPreset === preset.value
                    ? 'border-brand bg-brand/10 text-brand'
                    : 'border-border text-muted-foreground hover:text-foreground hover:border-foreground/30'
                }`}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* Custom input */}
        <div>
          <label className="text-xs text-muted-foreground mb-1 block">
            {type === 'cron' ? t('scheduledTasks.customCron') : t('scheduledTasks.customDuration')}
          </label>
          {type === 'cron' ? (
            <>
              <input
                type="text"
                value={customCron}
                onChange={(e) => { setCustomCron(e.target.value); setSelectedPreset(null); }}
                placeholder={t('scheduledTasks.cronPlaceholder')}
                className="w-full px-2 py-1.5 text-sm border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring font-mono"
              />
              {customCron.trim() && (
                <div className="mt-1 text-xs text-muted-foreground">
                  {(validTaskCron(customCron) && describeCron(customCron.trim())) || <span className="text-destructive">{t('scheduledTasks.cronFormat')}</span>}
                </div>
              )}
              <CronTimeZone value={timeZone} onChange={setTimeZone} />
            </>
          ) : (
            <div className="flex gap-1">
              <input
                type="text"
                inputMode="decimal"
                value={customAmount}
                onChange={(e) => { setCustomAmount(e.target.value.replace(/[^\d.]/g, '')); setSelectedPreset(null); }}
                placeholder={t('scheduledTasks.amountPlaceholder')}
                className="flex-1 min-w-0 px-2 py-1.5 text-sm border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
              {DURATION_UNITS.map((unit) => (
                <button
                  key={unit}
                  onClick={() => { setCustomUnit(unit); setSelectedPreset(null); }}
                  className={`px-3 text-xs rounded border transition-colors ${
                    customUnit === unit
                      ? 'border-brand bg-brand/10 text-brand'
                      : 'border-border text-muted-foreground hover:text-foreground hover:border-foreground/30'
                  }`}
                >
                  {t(`scheduledTasks.unit.${unit}`)}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Start time (interval tasks only) */}
        {type === 'interval' && (
          <div>
            <label className="text-xs text-muted-foreground mb-1 block">{t('scheduledTasks.startAt')}</label>
            <DateTimeField value={startAtInput} onChange={setStartAtInput}
              className="px-2 py-1 text-sm border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring" />
            <p className="text-xs text-muted-foreground mt-1">{t('scheduledTasks.startAtHint')}</p>
          </div>
        )}

        {/* Active time range (interval tasks only) */}
        {type === 'interval' && (
          <div>
            <div className="mb-1 text-muted-foreground">
              <OptionToggle testId="schedule-time-range" icon={Clock} label={t('scheduledTasks.limitTimeRange')}
                description={t('scheduledTasks.limitTimeRange')} checked={useTimeRange} onChange={setUseTimeRange} />
            </div>
            {useTimeRange && (
              <div className="flex items-center gap-2 mt-1">
                <TimeField
                  value={activeFrom}
                  onChange={setActiveFrom}
                  ariaLabel={t('scheduledTasks.limitTimeRange')}
                  className="flex-1 min-w-0 px-2 py-1 text-sm border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
                <span className="text-xs text-muted-foreground">{t('scheduledTasks.to')}</span>
                <TimeField
                  value={activeTo}
                  onChange={setActiveTo}
                  ariaLabel={t('scheduledTasks.limitTimeRange')}
                  className="flex-1 min-w-0 px-2 py-1 text-sm border border-border rounded bg-card text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
              </div>
            )}
          </div>
        )}

        {/* Submit button */}
        <button
          onClick={handleSubmit}
          disabled={!isValid()}
          className="w-full py-1.5 text-sm font-medium rounded bg-brand text-white hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isEdit ? t('scheduledTasks.saveBtn', { modKey: modKey() }) : t('scheduledTasks.createBtn', { modKey: modKey() })}
        </button>
      </div>
    </div>
  );
}
