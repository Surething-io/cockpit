'use client';

import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlarmClock, FolderOpen, FolderPlus, Pause, Play, Trash2, X } from 'lucide-react';
import { isImeKey, BoardSearch, MODAL_SHELL_CLASS } from '@cockpit/shared-ui';
import { DirectoryPane } from '@cockpit/feature-explorer';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { canPauseOrResume, isSessionPending } from '../shared/taskLifecycle';
import { getTaskSummary, type CreateTaskParams, type ScheduledTask, type TaskUpdate } from './useScheduledTasks';
import { useCommandRegistry } from './commandAutocomplete';
import { CommandText } from './CommandTextarea';
import { ScheduleTaskPopover, type TaskParams } from './ScheduleTaskPopover';
import { EngineBadge } from './EngineBadge';
import { SessionNumberBadge } from './SessionNumberBadge';
import { ScheduledTaskPreview } from './ScheduledTaskPreview';
import { formatMinutes } from './scheduleDuration';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadRecentSessions, type RecentSessionInfo } from './effect/agentClient';
import { matchRank } from './menuMatch';
import { groupByProject, projectNameOf, ProjectGroupHeader, sortGroupsByProjectOrder } from './SessionRowParts';

interface ScheduledTasksPanelProps {
  collapsed?: boolean;
  tasks: ScheduledTask[];
  unreadCount: number;
  /** Live "project.session" coordinates keyed `${cwd}\n${sessionId}`. A task
   *  whose target session has no open tab simply has no coordinate. */
  sessionNumbers?: Record<string, string>;
  /** Sidebar project order — numbers each group's chip like the project list. */
  projectOrder: readonly string[];
  /** Project of the active tab — its group chip is drawn active. */
  currentCwd?: string;
  onSwitchProject: (cwd: string, sessionId: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onTrigger: (id: string) => void;
  onDelete: (id: string) => void;
  onUpdateTask: (id: string, fields: TaskUpdate) => void;
  /** Create a task; resolves to it, or null when the server refused (already toasted). */
  onCreateTask: (params: CreateTaskParams) => Promise<ScheduledTask | null>;
  /** The count badge was clicked. Set = the badge becomes a button of its own;
   *  the rest of the entry still opens the board. */
  onBadgeClick?: () => void;
}

export function formatNextFire(ts: number, t: (key: string, opts?: Record<string, unknown>) => string, timeZone?: string): string {
  if (!ts) return '-';
  const diff = ts - Date.now();
  if (diff <= 0) return t('scheduledTasks.aboutToTrigger');
  if (diff < 60000) return t('scheduledTasks.secondsLater', { count: Math.ceil(diff / 1000) });
  if (diff < 3600000) return t('scheduledTasks.minutesLater', { count: Math.ceil(diff / 60000) });
  if (diff < 86400000) {
    const h = Math.floor(diff / 3600000);
    const m = Math.ceil((diff % 3600000) / 60000);
    return m > 0 ? t('scheduledTasks.hoursMinutesLater', { h, m }) : t('scheduledTasks.hoursLater', { h });
  }
  return new Date(ts).toLocaleDateString('zh-CN', { timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Grid anchor label: once it has passed only the time of day still matters. */
function formatStartAt(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return ms > Date.now() ? `${d.getMonth() + 1}/${d.getDate()} ${time}` : time;
}

export function formatType(task: ScheduledTask, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (task.type === 'once') return t('scheduledTasks.onceType', { duration: formatMinutes(task.delayMinutes ?? 0, t) });
  if (task.type === 'interval') {
    let base = t('scheduledTasks.everyDuration', { duration: formatMinutes(task.intervalMinutes ?? 0, t) });
    if (task.startAt) base += ` · ${t('scheduledTasks.fromTime', { time: formatStartAt(task.startAt) })}`;
    if (task.activeFrom && task.activeTo) return `${base} (${task.activeFrom}-${task.activeTo})`;
    return base;
  }
  if (task.type === 'cron') return [task.cron || 'cron', task.timeZone].filter(Boolean).join(' · ');
  return task.type;
}

/**
 * The engine this task will actually fire on. `engine` is a snapshot taken at
 * creation and is absent on tasks made before it was persisted — those run on
 * claude, which is also what the dispatcher falls back to (sendChatMessageEff).
 */
export function getTaskEngine(task: ScheduledTask): string {
  return task.engine || 'claude';
}

/** Model is only meaningful for the engines that carry one; keep it in the tooltip. */
export function getEngineTooltip(task: ScheduledTask): string {
  const engine = getTaskEngine(task);
  return task.model ? `${engine} · ${task.model}` : engine;
}

/**
 * A once task is marked `completed` when its run is CLAIMED, before anything is sent
 * (so a crash can never re-send it). While that run is in flight it is not finished.
 */
export function isFinished(task: ScheduledTask): boolean {
  return !!task.completed && !task.firingSince;
}

/** Result label for a finished run. */
export function resultText(task: ScheduledTask, t: (key: string) => string): string {
  if (task.lastResult === 'success') return t('scheduledTasks.success');
  if (task.lastResult === 'missed') return t('scheduledTasks.missed');
  if (task.lastResult === 'interrupted') return t('scheduledTasks.interrupted');
  if (task.lastResult === 'cancelled') return t('scheduledTasks.cancelled');
  return t('scheduledTasks.failure');
}

/** Label of a claimed run: waiting in its session's queue, or running. */
export function inFlightText(task: ScheduledTask, t: (key: string) => string): string {
  return t(task.queuedSince ? 'scheduledTasks.queued' : 'scheduledTasks.inFlight');
}

export function getStatusText(task: ScheduledTask, t: (key: string) => string): string {
  if (task.firingSince) return inFlightText(task, t);
  if (isFinished(task)) return t('scheduledTasks.completed');
  if (task.paused) return t('scheduledTasks.paused');
  return t('common.running');
}

/** When the task last happened. Never fired → the moment it was created. */
function occurredAt(task: ScheduledTask): number {
  return task.lastFiredAt ?? task.createdAt;
}

/**
 * Order tasks by status — three tiers, each sorted by the time that tier is
 * actually read by — and return them concatenated. The session column lists
 * tasks this way, and the board uses it to pick the row it opens on; the
 * board's own list keeps fixed positions instead (groupTasksForBoard).
 *
 * - `pendingReview` — anything that has finished and is worth looking at: an
 *   unread result, or a one-off that has run to completion. Unread first, then
 *   most recently fired. A `completed` task that has already been read still
 *   belongs here rather than in `upcoming`: it will never fire again, so listing
 *   it among the things waiting to run would be a lie.
 * - `upcoming` — armed tasks, soonest first, so the top of the list answers
 *   "what fires next".
 * - `paused` — most recently fired first; there is no next fire to sort by.
 *
 * NOTE: this ordering deliberately overrides the server's `sortIndex`
 * (getTasks sorts by `sortIndex ?? createdAt`, and a `reorder` action exists):
 * manual ordering has no entry point in this UI.
 */
export function orderTasks(tasks: ScheduledTask[]): ScheduledTask[] {
  const pendingReview: ScheduledTask[] = [];
  const upcoming: ScheduledTask[] = [];
  const paused: ScheduledTask[] = [];
  for (const task of tasks) {
    if (task.unread || isFinished(task)) pendingReview.push(task);
    else if (task.paused) paused.push(task);
    else upcoming.push(task);
  }
  pendingReview.sort(
    (a, b) => Number(!!b.unread) - Number(!!a.unread) || occurredAt(b) - occurredAt(a),
  );
  // A task with no armed timer sorts last instead of jumping to the front on 0.
  const nextFire = (task: ScheduledTask) => task.nextFireTime || Number.MAX_SAFE_INTEGER;
  upcoming.sort((a, b) => nextFire(a) - nextFire(b));
  paused.sort((a, b) => occurredAt(b) - occurredAt(a));
  return [...pendingReview, ...upcoming, ...paused];
}

/**
 * The board's list: projects in sidebar order, tasks by creation inside each.
 * Nothing here depends on a task's state, so pausing, resuming or finishing a
 * run never moves a row — state shows in the row's styling only.
 */
export function groupTasksForBoard(tasks: readonly ScheduledTask[], projectOrder: readonly string[]) {
  const byCreation = [...tasks].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return sortGroupsByProjectOrder(groupByProject(byCreation), projectOrder);
}

/** The first tier of orderTasks — what a group header counts as "to review". */
const isPendingReview = (task: ScheduledTask) => !!task.unread || isFinished(task);

/** Why the last run failed, for the tooltip of its label. */
const failureReason = (task: ScheduledTask) =>
  task.lastResult === 'error' && !task.firingSince ? task.lastError : undefined;

/** The next-fire / outcome label: queued or in flight, result once finished, paused, or the countdown. */
function whenText(task: ScheduledTask, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (task.firingSince) return inFlightText(task, t);
  // A completed task keeps a stale `nextFireTime` from its last arming, so it
  // must never be rendered as a countdown.
  if (isFinished(task)) return resultText(task, t);
  if (task.paused) return t('scheduledTasks.paused');
  return formatNextFire(task.nextFireTime, t, task.timeZone);
}

const rowIconButton = 'p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover';

/**
 * "Run now": a running figure, drawn in lucide's style (24 grid, 2px round
 * stroke) since lucide has none. Play stays "resume" — the two sit side by side.
 */
function RunNowIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="15" cy="4" r="2" />
      <path d="M5 11l3-3h5l2 3h3" />
      <path d="M13 8l-2 6" />
      <path d="M11 14l-3 6H5" />
      <path d="M11 14l4 3v4" />
    </svg>
  );
}

/** Search over what a row shows and where the task runs. */
function matchesTask(task: ScheduledTask, needle: string): boolean {
  return [getTaskSummary(task), task.cwd, task.taskFile].some(v => v?.toLowerCase().includes(needle));
}

/**
 * ScheduledTasksPanel — the sidebar entry plus the board it opens, laid out
 * like the Skills and Bots boards: search over the tasks grouped by
 * project on the left with each row's run and pause controls, and the selected
 * task on the right — a detail header over its tabs: files (a task with a
 * folder), session and settings.
 *
 * Uses a full-viewport `fixed inset-0` overlay so it escapes the three-panel
 * SwipeableViewContainer boundaries (see CLAUDE.md UI layout notes).
 */
export function ScheduledTasksPanel({
  collapsed,
  tasks,
  unreadCount,
  sessionNumbers,
  projectOrder,
  currentCwd,
  onSwitchProject,
  onPause,
  onResume,
  onTrigger,
  onDelete,
  onUpdateTask,
  onCreateTask,
  onBadgeClick,
}: ScheduledTasksPanelProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Command lines in a task message show as chips, as they will in the session it runs in.
  const { matchLine: matchCommandLine } = useCommandRegistry({ enabled: isOpen });
  // Which task the right-hand side follows. Reset on close so every open lands
  // on the newest task pending review again.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The header's "Add from a folder" dialog.
  const [addingFromFolder, setAddingFromFolder] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);

  const visibleTasks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? tasks.filter(task => matchesTask(task, needle)) : tasks;
  }, [tasks, query]);
  const groups = useMemo(() => groupTasksForBoard(visibleTasks, projectOrder), [visibleTasks, projectOrder]);
  const selectedTask = selectedId ? tasks.find(task => task.id === selectedId) ?? null : null;

  // Auto-select the first task in status order, wherever its row sits — opening
  // the board shows the newest finished run without a click. Only fills a hole
  // (nothing selected, or the selection was deleted); it never steals a
  // selection the user made.
  useEffect(() => {
    if (!isOpen || selectedTask) return;
    setSelectedId(orderTasks(visibleTasks)[0]?.id ?? null);
  }, [isOpen, selectedTask, visibleTasks]);

  // The auto-selected row can be anywhere in the list, so bring it into view.
  // A no-op for a row the user clicked, which is already visible.
  useEffect(() => {
    if (!isOpen || !selectedId) return;
    listRef.current?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, selectedId]);

  // Auto-refresh display (countdown)
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setTick(n => n + 1), 10000);
    return () => clearInterval(timer);
  }, [isOpen]);

  const closeBoard = useCallback(() => {
    setIsOpen(false);
    setSelectedId(null);
    setQuery('');
    setAddingFromFolder(false);
  }, []);

  // ESC closes the innermost thing open: the folder dialog, then the board.
  // The schedule forms handle ESC themselves and stop it there.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (addingFromFolder) setAddingFromFolder(false);
      else closeBoard();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, closeBoard, addingFromFolder]);

  /**
   * Opening the session is what clears `unread` — selecting a row deliberately
   * does NOT: a look at the board is not a read, and the result must stay
   * flagged until its session is opened.
   */
  const openSession = useCallback((task: ScheduledTask) => {
    onSwitchProject(task.cwd, task.sessionId);
    closeBoard();
  }, [onSwitchProject, closeBoard]);

  /**
   * One row: engine, what it sends, its run controls, then schedule and when.
   * A div, not a button: the controls inside are buttons of their own. They
   * show on hover and on the selected row; a click on them does not select.
   */
  const renderRow = (task: ScheduledTask) => {
    const selected = task.id === selectedId;
    // Same precedence as whenText: a run in flight or a result outranks paused.
    const showsPaused = !!task.paused && !task.firingSince && !isFinished(task);
    const act = (event: React.MouseEvent, run: () => void) => { event.stopPropagation(); run(); };
    return (
      <div
        key={task.id}
        role="button"
        tabIndex={0}
        data-selected={selected || undefined}
        onClick={() => setSelectedId(task.id)}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(task.id); } }}
        className={`group w-full text-left rounded-md px-3 py-2 scroll-mt-9 cursor-pointer transition-colors ${
          selected ? 'bg-brand/10' : task.unread ? 'bg-brand/5 hover:bg-hover' : 'hover:bg-hover'
        } ${isFinished(task) ? 'opacity-70' : ''}`}
      >
        <div className="flex items-center gap-1.5">
          <EngineBadge engine={getTaskEngine(task)} tooltip={getEngineTooltip(task)} />
          <span className="flex-1 min-w-0 text-xs text-foreground line-clamp-2 whitespace-pre-wrap break-words">
            <CommandText text={getTaskSummary(task)} matchLine={matchCommandLine} variant="chip" />
          </span>
          <div className={`flex items-center flex-shrink-0 ${selected ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100'}`}>
            <button
              onClick={(event) => act(event, () => onTrigger(task.id))}
              disabled={!!task.firingSince}
              className={`${rowIconButton} disabled:opacity-40`}
              data-tooltip={t('scheduledTasks.runNow')}
              aria-label={t('scheduledTasks.runNow')}
            >
              <RunNowIcon className="w-3.5 h-3.5" />
            </button>
            {/* Disabled exactly when the server would refuse (canPauseOrResume).
                The tooltip sits on a wrapper — a disabled button gets no hover. */}
            {!canPauseOrResume(task) ? (
              <span data-tooltip={t('scheduledTasks.pauseFinished')}>
                <button disabled className={`${rowIconButton} disabled:opacity-40 disabled:pointer-events-none`} aria-label={t('scheduledTasks.pauseFinished')}>
                  <Pause className="w-3.5 h-3.5" />
                </button>
              </span>
            ) : task.paused ? (
              <button onClick={(event) => act(event, () => onResume(task.id))} className={rowIconButton}
                data-tooltip={t('scheduledTasks.resume')} aria-label={t('scheduledTasks.resume')}>
                <Play className="w-3.5 h-3.5 text-green-11" />
              </button>
            ) : (
              <button onClick={(event) => act(event, () => onPause(task.id))} className={rowIconButton}
                data-tooltip={t('scheduledTasks.pause')} aria-label={t('scheduledTasks.pause')}>
                <Pause className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <SessionNumberBadge coordinate={sessionNumbers?.[`${task.cwd}\n${task.sessionId}`]} />
        </div>
        <div className="flex items-center gap-1.5 mt-0.5 pl-[22px] text-[11px] text-muted-foreground">
          <span className="truncate">{formatType(task, t)}</span>
          {showsPaused ? (
            <span className="ml-auto flex-shrink-0 text-amber-11" data-tooltip={failureReason(task)}>{whenText(task, t)}</span>
          ) : (
            <>
              <span>·</span>
              <span className="flex-shrink-0" data-tooltip={failureReason(task)}>{whenText(task, t)}</span>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* The count badge sits beside the entry button, not inside it (no button
          in a button) — same shape as the recent-sessions entry above. */}
      <div className="relative flex items-center gap-1 rounded-lg hover:bg-hover transition-colors">
        <button
          onClick={() => setIsOpen(true)}
          className={`flex flex-1 min-w-0 items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground transition-colors ${
            collapsed ? 'justify-center' : ''
          }`}
          title={collapsed ? t('scheduledTasks.title') : undefined}
        >
          {/* AlarmClock — must match the chat input's scheduled-tasks button, and
              must NOT be a bare clock: this row sits directly under the recent
              sessions entry, whose icon is a clock face with a history arrow. */}
          <AlarmClock className="w-5 h-5 flex-shrink-0" />
          {!collapsed && <span className="text-sm flex-1 text-left">{t('scheduledTasks.title')}</span>}
        </button>
        {/* Completed-result count badge */}
        {unreadCount > 0 ? (
          onBadgeClick ? (
            <button
              type="button"
              onClick={onBadgeClick}
              className={`min-w-[18px] h-[18px] px-1 bg-orange-11/15 text-orange-11 text-xs font-medium rounded-full flex flex-shrink-0 items-center justify-center hover:ring-1 hover:ring-orange-11/60 transition-shadow ${
                collapsed ? 'absolute z-10 -top-1 -right-1' : 'mr-1'
              }`}
              data-tooltip={t('sessions.unreadCount', { count: unreadCount })}
              aria-label={t('sessions.unreadCount', { count: unreadCount })}
            >
              {unreadCount}
            </button>
          ) : (
            <span className={`pointer-events-none min-w-[18px] h-[18px] px-1 bg-orange-11/15 text-orange-11 text-xs font-medium rounded-full flex flex-shrink-0 items-center justify-center ${
              collapsed ? 'absolute -top-1 -right-1' : 'mr-1'
            }`}>
              {unreadCount}
            </span>
          )
        ) : collapsed && tasks.length > 0 ? (
          <span className="pointer-events-none absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 text-muted-foreground text-xs font-medium rounded-full flex items-center justify-center bg-popover border border-border">
            {tasks.length}
          </span>
        ) : null}
      </div>

      {isOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center">
          <div className="absolute inset-0 bg-scrim" onClick={closeBoard} />
          <div className={MODAL_SHELL_CLASS}>
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
              <h2 className="text-sm font-medium text-foreground">{t('scheduledTasks.title')}</h2>
              <div className="flex items-center gap-2">
                {/* Like the Bots board's: schedule a folder that already has a
                    TASK.md. Writing a new one is the /task skill's job. */}
                <button
                  onClick={() => setAddingFromFolder(true)}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-border hover:bg-hover"
                >
                  <FolderPlus className="w-4 h-4" />
                  {t('scheduledTasks.addFromFolder')}
                </button>
                <button onClick={closeBoard} className="p-1 text-muted-foreground hover:text-foreground" aria-label={t('common.close')}>
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 flex min-h-0">
              {/* Left: one card per project, in fixed positions (groupTasksForBoard).
                  Padding stays off the scroll node so the sticky group header
                  does not leave a strip of rows above it. Below `md` the detail
                  is dropped and the list takes the full width. */}
              <div className="w-full md:w-[300px] min-h-0 flex-shrink-0 md:border-r border-border flex flex-col">
                <BoardSearch value={query} onChange={setQuery} placeholder={t('tabBar.searchTasks')} />
                <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto">
                  <div className="p-3 space-y-3">
                    {groups.map((group) => {
                      const pending = group.items.filter(isPendingReview).length;
                      return (
                        /* No overflow-hidden here: it would make the card the
                           sticky header's scroll container. */
                        <div key={group.cwd} className="rounded-lg border border-border">
                          <ProjectGroupHeader cwd={group.cwd} projectOrder={projectOrder} currentCwd={currentCwd}>
                            {pending > 0 && (
                              <span className="text-orange-11">· {t('scheduledTasks.pendingCount', { count: pending })}</span>
                            )}
                            <span className="ml-auto tabular-nums text-foreground-subtle">{group.items.length}</span>
                          </ProjectGroupHeader>
                          <div className="p-1 space-y-0.5">{group.items.map(renderRow)}</div>
                        </div>
                      );
                    })}

                    {tasks.length > 0 && groups.length === 0 && (
                      <p className="text-center text-xs text-muted-foreground py-6">{t('tabBar.noMatchingTasks')}</p>
                    )}

                    {tasks.length === 0 && (
                      <div className="text-center text-muted-foreground py-4 text-xs space-y-2">
                        <p>{t('scheduledTasks.noScheduledTasks')}</p>
                        <p>
                          {t('scheduledTasks.createPrefix')}{' '}
                          <code className="px-1.5 py-0.5 rounded bg-muted text-foreground font-mono text-xs">/task</code>
                          {' '}{t('scheduledTasks.createSuffix')}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="hidden md:flex flex-1 min-w-0">
                {selectedTask ? (
                  <TaskDetail
                    // Remount per task: the tab, the settings draft and the
                    // transcript only make sense for one task.
                    key={selectedTask.id}
                    task={selectedTask}
                    onOpenSession={() => openSession(selectedTask)}
                    onDelete={() => onDelete(selectedTask.id)}
                    onUpdate={(fields) => onUpdateTask(selectedTask.id, fields)}
                    onOpenDirectory={closeBoard}
                  />
                ) : (
                  <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
                    {t('scheduledTasks.selectTaskHint')}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {isOpen && addingFromFolder && (
        <AddFromFolderDialog
          onCancel={() => setAddingFromFolder(false)}
          onCreate={onCreateTask}
          onCreated={(task) => { setAddingFromFolder(false); setSelectedId(task.id); }}
        />
      )}
    </>
  );
}

/** `/a/b` or `/a/b/` → folder `/a/b`, file `/a/b/TASK.md`; a `.md` path is the file itself. */
export function taskFolderOf(input: string): { folder: string; file: string } | null {
  const value = input.trim().replace(/[\\/]+$/, '');
  if (!value) return null;
  if (/\.md$/i.test(value)) {
    const cut = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
    return cut > 0 ? { folder: value.slice(0, cut), file: value } : null;
  }
  const sep = value.includes('\\') && !value.includes('/') ? '\\' : '/';
  return { folder: value, file: `${value}${sep}TASK.md` };
}

interface AddFromFolderDialogProps {
  readonly onCancel: () => void;
  readonly onCreate: (params: CreateTaskParams) => Promise<ScheduledTask | null>;
  readonly onCreated: (task: ScheduledTask) => void;
}

/**
 * Schedule a folder that already holds a TASK.md: the folder is the task's
 * working directory and TASK.md its prompt, in a session of its own with No
 * history context on — what `/task` would have set up. Two steps: the folder,
 * then the same schedule form the chat uses, with engine and model.
 */
function AddFromFolderDialog({ onCancel, onCreate, onCreated }: AddFromFolderDialogProps) {
  const { t } = useTranslation();
  const [path, setPath] = useState('');
  const [target, setTarget] = useState<{ folder: string; file: string } | null>(null);
  // The form closes itself right after handing over its fields; while the
  // server decides, that close must not drop what was entered.
  const submittingRef = useRef(false);

  const create = useCallback(async (params: TaskParams) => {
    if (!target) return;
    submittingRef.current = true;
    const task = await onCreate({ ...params, cwd: target.folder });
    submittingRef.current = false;
    if (task) onCreated(task);
  }, [target, onCreate, onCreated]);

  const next = () => {
    const parsed = taskFolderOf(path);
    if (parsed) setTarget(parsed);
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={onCancel} />
      {target ? (
        <div className="relative">
          <ScheduleTaskPopover
            unanchored
            initialTaskFile={target.file}
            runner={{ engine: 'claude', model: '', noHistory: true }}
            onCreate={(params) => { void create(params); }}
            onClose={() => { if (!submittingRef.current) onCancel(); }}
          />
        </div>
      ) : (
        <div className="relative w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
          <h3 className="text-sm font-medium text-foreground mb-4">{t('scheduledTasks.addFromFolder')}</h3>
          <input
            autoFocus
            value={path}
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isImeKey(event)) next();
            }}
            placeholder={t('scheduledTasks.folderPlaceholder')}
            className="w-full px-3 py-2 text-sm font-mono border border-border rounded bg-background"
          />
          <p className="text-xs text-muted-foreground mt-3">{t('scheduledTasks.folderHint')}</p>
          <div className="flex justify-end gap-2 mt-5">
            <button onClick={onCancel} className="px-3 py-1.5 text-xs rounded border border-border">
              {t('common.cancel')}
            </button>
            <button
              disabled={!taskFolderOf(path)}
              onClick={next}
              className="px-3 py-1.5 text-xs rounded bg-brand text-white disabled:opacity-50"
            >
              {t('common.confirm')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface TaskDetailProps {
  readonly task: ScheduledTask;
  readonly onOpenSession: () => void;
  readonly onDelete: () => void;
  readonly onUpdate: (fields: TaskUpdate) => void;
  /** The folder opened in the Explorer; the board gets out of the way. */
  readonly onOpenDirectory: () => void;
}

const iconButton = 'p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-hover';

/** The selected task: a header with its actions, over its session or its settings. */
function TaskDetail({ task, onOpenSession, onDelete, onUpdate, onOpenDirectory }: TaskDetailProps) {
  const { t } = useTranslation();
  // A task with a folder gets a Files tab and opens on it, like a Bot: the
  // folder is what the task is. A message task opens on its session.
  const home = task.taskDir ? 'files' : 'session';
  const [tab, setTab] = useState<'files' | 'session' | 'settings'>(home);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Every task has a directory: the folder its prompt file lives in (for a
  // /task folder, the task itself), else the project it runs in.
  // Split by the server (taskDir / taskEntry), never here: path rules are the platform's.
  const fileFolder = task.taskDir ?? null;
  const directory = fileFolder ?? task.cwd;
  const openDirectory = () => {
    publishTopic(Topics.OpenProject, fileFolder
      ? { cwd: fileFolder, file: task.taskEntry }
      : { cwd: task.cwd });
    onOpenDirectory();
  };
  const subtitle = [
    formatType(task, t),
    whenText(task, t),
    getEngineTooltip(task),
    ...(task.noHistory ? [t('chat.noHistory')] : []),
  ].join(' · ');

  const tabButton = (key: typeof tab, label: string) => (
    <button
      onClick={() => setTab(key)}
      className={`px-3 py-1 transition-colors ${
        tab === key ? 'bg-brand text-white' : 'text-muted-foreground hover:text-foreground hover:bg-hover'
      }`}
    >
      {label}
    </button>
  );

  const controls: ReactNode = (
    <div className="flex items-center gap-1 flex-shrink-0">
      <div className="flex items-center rounded-md border border-border overflow-hidden text-xs mr-1">
        {fileFolder && tabButton('files', t('scheduledTasks.tabFiles'))}
        {tabButton('session', t('scheduledTasks.tabSession'))}
        {tabButton('settings', t('scheduledTasks.tabSettings'))}
      </div>
      <button
        onClick={openDirectory}
        className={iconButton}
        data-tooltip={t('scheduledTasks.openDirectory')}
        aria-label={t('scheduledTasks.openDirectory')}
      >
        <FolderOpen className="w-4 h-4" />
      </button>
      {/* Two clicks: the task and its schedule go; its session stays. */}
      {confirmingDelete ? (
        <div className="flex items-center gap-1">
          <button onClick={onDelete} className="px-2 py-1 text-xs rounded bg-red-9 text-white hover:bg-red-10">
            {t('common.delete')}
          </button>
          <button onClick={() => setConfirmingDelete(false)} className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground">
            {t('common.cancel')}
          </button>
        </div>
      ) : (
        <button
          onClick={() => setConfirmingDelete(true)}
          className="p-1.5 rounded text-muted-foreground hover:text-destructive hover:bg-red-9/10"
          data-tooltip={t('common.delete')}
          aria-label={t('common.delete')}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
    </div>
  );

  if (tab === 'files' && fileFolder) {
    return (
      <DirectoryPane
        endpoint="/api/scheduled-tasks/files"
        id={task.id}
        entryFile={task.taskEntry ?? ''}
        title={getTaskSummary(task)}
        actions={controls}
        onClose={() => setTab('session')}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0">
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border flex-shrink-0">
        <div className="flex-1 min-w-0">
          <h2 className="text-sm font-medium text-foreground truncate" data-tooltip={getTaskSummary(task)}>{getTaskSummary(task)}</h2>
          <div className="text-xs text-muted-foreground mt-0.5 truncate">{subtitle}</div>
          <div className="text-xs text-muted-foreground mt-0.5 truncate font-mono" data-tooltip={directory}>{directory}</div>
        </div>
        {controls}
      </div>

      {tab === 'session' ? (
        <ScheduledTaskPreview task={task} onOpenSession={onOpenSession} />
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          <TaskSessionField task={task} onUpdate={onUpdate} />
          <ScheduleTaskPopover
            // The form's toggle is the bound session's: another session starts
            // a fresh form from its values, never carrying the old one's.
            key={`${task.cwd}\n${task.sessionId}`}
            embedded
            onClose={() => setTab(home)}
            onCreate={() => {}}
            editTask={task}
            // Engine, model and the toggle are the session's: only the toggle
            // is editable here, and only a change to it is sent.
            runner={{ engine: task.engine ?? 'claude', model: task.model ?? '', noHistory: !!task.noHistory }}
            onUpdate={(_, fields) => onUpdate(fields)}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Which session hosts the task. A session is the container its runs land in;
 * any session can host any number of tasks, and a task sits in exactly one.
 * Moving it leaves the old session and its history where they are.
 */
function TaskSessionField({ task, onUpdate }: { task: ScheduledTask; onUpdate: (fields: TaskUpdate) => void }) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  // Not started yet: an own-session task before its first run.
  const pending = isSessionPending(task);
  return (
    <div className="max-w-xl">
      <div className="text-xs text-muted-foreground mb-1">{t('scheduledTasks.session')}</div>
      <div className="flex items-center gap-2 px-2 py-1.5 rounded border border-border bg-card">
        <EngineBadge engine={getTaskEngine(task)} tooltip={getEngineTooltip(task)} />
        <div className="flex-1 min-w-0">
          <div className="text-xs text-foreground truncate" data-tooltip={task.cwd}>{projectNameOf(task.cwd)}</div>
          <div className="text-[11px] text-muted-foreground truncate font-mono">
            {pending ? t('scheduledTasks.sessionNotStarted') : task.sessionId}
          </div>
        </div>
        <button
          onClick={() => setPicking(true)}
          className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground hover:bg-hover"
        >
          {t('scheduledTasks.changeSession')}
        </button>
      </div>
      {picking && (
        <SessionPickerDialog
          current={task.sessionId}
          onCancel={() => setPicking(false)}
          onPick={(fields) => { setPicking(false); onUpdate(fields); }}
        />
      )}
    </div>
  );
}

/** Recent sessions across projects, searchable. */
function SessionPickerDialog({ current, onCancel, onPick }: {
  current: string;
  onCancel: () => void;
  onPick: (fields: TaskUpdate) => void;
}) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<ReadonlyArray<RecentSessionInfo> | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    void BrowserRuntime.runPromiseExit(loadRecentSessions()).then((exit) => {
      if (!cancelled) setSessions(exit._tag === 'Success' ? exit.value : []);
    });
    return () => { cancelled = true; };
  }, []);

  // Claims ESC before the board's own handler: this dialog closes, not the board.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onCancel]);

  const rows = useMemo(() => {
    const titled = (sessions ?? [])
      .filter((s) => s.sessionId !== current)
      .map((s) => ({ s, label: s.title || s.lastUserMessage || s.sessionId }));
    const needle = query.trim();
    if (!needle) return titled.slice(0, 200);
    return titled
      .map((row) => ({ row, rank: matchRank(`${row.label} ${projectNameOf(row.s.cwd)}`, needle) }))
      .filter((r): r is { row: typeof titled[number]; rank: number } => r.rank !== null)
      .sort((a, b) => a.rank - b.rank)
      .map((r) => r.row)
      .slice(0, 200);
  }, [sessions, current, query]);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={onCancel} />
      <div className="relative w-full max-w-lg max-h-[70dvh] flex flex-col rounded-xl border border-border bg-card shadow-xl">
        <div className="p-4 border-b border-border">
          <h3 className="text-sm font-medium text-foreground mb-3">{t('scheduledTasks.changeSession')}</h3>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('scheduledTasks.searchSessions')}
            className="w-full px-3 py-1.5 text-sm border border-border rounded bg-background"
          />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
          {sessions === null ? (
            <div className="text-xs text-muted-foreground text-center py-4">{t('common.loading')}</div>
          ) : rows.map(({ s, label }) => (
            <button
              key={`${s.cwd}\n${s.sessionId}`}
              onClick={() => onPick({ sessionId: s.sessionId, cwd: s.cwd })}
              className="w-full flex items-center gap-2 text-left px-3 py-2 rounded hover:bg-hover"
            >
              <EngineBadge engine={s.engine ?? 'claude'} />
              <span className="flex-1 min-w-0">
                <span className="block text-xs text-foreground truncate">{label}</span>
                <span className="block text-[11px] text-muted-foreground truncate" data-tooltip={s.cwd}>{projectNameOf(s.cwd)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
