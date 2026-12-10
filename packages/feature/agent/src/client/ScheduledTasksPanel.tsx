'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AlarmClock } from 'lucide-react';
import { toast, MODAL_SHELL_CLASS } from '@cockpit/shared-ui';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { getTaskSummary } from './useScheduledTasks';
import { useCommandRegistry } from './commandAutocomplete';
import { CommandText } from './CommandTextarea';
import type { ScheduledTask } from './useScheduledTasks';
import { ScheduleTaskPopover } from './ScheduleTaskPopover';
import { MdPreviewModal } from './MdPreviewModal';
import { EngineBadge } from './EngineBadge';
import { SessionNumberBadge } from './SessionNumberBadge';
import { ScheduledTaskPreview } from './ScheduledTaskPreview';
import { readFileForPreview } from './effect/agentClient';
import { formatMinutes } from './scheduleDuration';
import { groupByProject, ProjectGroupHeader } from './SessionRowParts';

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
  onUpdateTask: (id: string, fields: Partial<Pick<ScheduledTask, 'message' | 'taskFile' | 'type' | 'delayMinutes' | 'intervalMinutes' | 'activeFrom' | 'activeTo' | 'startAt' | 'cron'>>) => void;
  /** The count badge was clicked. Set = the badge becomes a button of its own;
   *  the rest of the entry still opens the board. */
  onBadgeClick?: () => void;
}

export function formatNextFire(ts: number, t: (key: string, opts?: Record<string, unknown>) => string): string {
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
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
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
  if (task.type === 'cron') return task.cron || 'cron';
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
  if (task.lastResult === 'interrupted') return t('scheduledTasks.interrupted');
  return t('scheduledTasks.failure');
}

export function getStatusText(task: ScheduledTask, t: (key: string) => string): string {
  if (task.firingSince) return t('scheduledTasks.inFlight');
  if (isFinished(task)) return t('scheduledTasks.completed');
  if (task.paused) return t('scheduledTasks.paused');
  return t('common.running');
}

/** When the task last happened. Never fired → the moment it was created. */
function occurredAt(task: ScheduledTask): number {
  return task.lastFiredAt ?? task.createdAt;
}

/**
 * Order the board by status — three tiers, each sorted by the time that tier is
 * actually read by — and return them concatenated. The left column then groups
 * this list by project in order of first appearance, so a project with a result
 * waiting to be reviewed floats to the top, and the tiers keep their order
 * inside each project:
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
 * (getTasks sorts by `sortIndex ?? createdAt`, and a `reorder` action exists).
 * Manual ordering has no entry point in this UI and cannot coexist with
 * grouping — the board is status-ordered, then project-grouped.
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

/** The first tier of orderTasks — what a group header counts as "to review". */
const isPendingReview = (task: ScheduledTask) => !!task.unread || isFinished(task);

/**
 * ScheduledTasksPanel — the sidebar clock button plus the full-viewport task
 * board it opens.
 *
 * Shares MODAL_SHELL_CLASS with RecentSessionsModal and the other boards, so
 * the sidebar's "list of things happening elsewhere" surfaces size alike; the
 * body is a list + preview split rather than that modal's card grid. There is
 * no search box here and no loading /
 * error state: tasks arrive as props from useScheduledTasks and stay in the
 * low tens, so filtering would be dead weight.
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
  onBadgeClick,
}: ScheduledTasksPanelProps) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  // Command lines in a task message show as chips, as they will in the session it runs in.
  const { matchLine: matchCommandLine } = useCommandRegistry();
  // Editing hangs off the row's Edit button as a popover, the same shape the
  // create flow uses from ChatInput — so the anchor element travels with the state.
  const [editingTask, setEditingTask] = useState<ScheduledTask | null>(null);
  const editAnchorRef = useRef<HTMLElement | null>(null);
  const editPopoverRef = useRef<HTMLDivElement>(null);
  const [editPos, setEditPos] = useState<{ top: number; left: number } | null>(null);

  const closeEdit = useCallback(() => {
    setEditingTask(null);
    editAnchorRef.current = null;
    setEditPos(null);
  }, []);
  // Task-file preview: the path is set on click, the content arrives async.
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);

  // Which task the right-hand transcript follows. Reset on close so every open
  // lands on the top of "pending review" again.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Delete is two-step (the SkillCard / HtmlAppCard pattern): the X arms the
  // card, a second click on "confirm" deletes. Held panel-side rather than in
  // each row because renderActions is a plain function, not a component — and a
  // single id gives "arming another card disarms the previous one" for free.
  // Disarmed on mouse-leave so a card can never sit armed waiting for the next
  // hover (the rough edge the SkillsModal version has).
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeTasks = tasks.filter(t => !isFinished(t));
  const runningCount = activeTasks.filter(t => !t.paused).length;

  const groups = useMemo(() => groupByProject(orderTasks(tasks)), [tasks]);
  const selectedTask = selectedId ? tasks.find(t => t.id === selectedId) ?? null : null;

  // Auto-select the first card in board order — with pending-review tasks
  // ordered first, opening the board shows the newest finished run without a click.
  // Only fills a hole (nothing selected, or the selection was deleted); it never
  // steals a selection the user made.
  useEffect(() => {
    if (!isOpen || selectedTask) return;
    const first = groups[0]?.items[0];
    setSelectedId(first?.id ?? null);
  }, [isOpen, selectedTask, groups]);

  // Auto-refresh display (countdown)
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setTick(t => t + 1), 10000);
    return () => clearInterval(timer);
  }, [isOpen]);

  // Read the task file when a preview opens. The path is absolute and may sit
  // outside any project, so this goes through /api/file rather than the
  // cwd-relative file routes.
  useEffect(() => {
    if (!previewPath) return;
    let cancelled = false;
    // Drop any previous file's content first: the modal renders as soon as both
    // are set, so a stale body would flash before this fetch lands.
    setPreviewContent(null);
    BrowserRuntime.runPromiseExit(readFileForPreview(previewPath)).then((exit) => {
      if (cancelled) return;
      if (exit._tag === 'Success' && exit.value.content !== undefined) {
        setPreviewContent(exit.value.content);
      } else {
        // Deleted, moved, too large or binary — the same failure the dispatcher
        // pre-checks for. Drop back to the board instead of showing an empty shell.
        toast(t('toast.readFileFailed'), 'error');
        setPreviewPath(null);
      }
    });
    return () => { cancelled = true; };
  }, [previewPath, t]);

  const closePreview = useCallback(() => {
    setPreviewPath(null);
    setPreviewContent(null);
  }, []);

  /**
   * One copy button per card, carrying whichever half of the mutually-exclusive
   * pair the task actually uses: the absolute path for a file-backed task, the
   * text for a typed one. Both are values the card can only ever show truncated.
   */
  const handleCopy = useCallback(async (task: ScheduledTask) => {
    const isFile = !!task.taskFile;
    try {
      await navigator.clipboard.writeText(isFile ? task.taskFile! : task.message);
      toast(t(isFile ? 'common.copiedPath' : 'toast.copiedMessage'), 'success');
    } catch {
      // Clipboard writes reject without a user gesture or on an insecure origin.
      toast(t('common.copyFailed'), 'error');
    }
  }, [t]);

  const closeBoard = useCallback(() => {
    setIsOpen(false);
    setSelectedId(null);
  }, []);

  // Close on ESC, innermost surface first: the preview, then the edit popover,
  // then the board itself. The popover also handles ESC on its own container for
  // the focused case; both paths just clear the same state, so a double fire is
  // harmless — what matters is that ESC never closes the board out from under an
  // open editor.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (previewPath) { closePreview(); return; }
      if (editingTask) { closeEdit(); return; }
      closeBoard();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, editingTask, previewPath, closePreview, closeBoard, closeEdit]);

  // Anchor the edit popover to the right of the Edit button, flipping to its
  // left only when the right side runs out of room. Vertically it lines up with
  // the button's top edge and slides up just enough to stay on screen, so it
  // reads as hanging off that row rather than floating under it. Runs in a
  // layout effect so the first paint is already in place. Re-runs on scroll
  // (capture, to catch the list's own scroll container) and resize so the
  // popover tracks its row.
  useLayoutEffect(() => {
    if (!editingTask) return;

    const place = () => {
      const anchor = editAnchorRef.current;
      const el = editPopoverRef.current;
      if (!anchor || !el) return;
      const a = anchor.getBoundingClientRect();
      // A zero rect means the row was re-mounted (regrouped) — keep the last spot
      // rather than teleporting the popover to the corner.
      if (!a.width && !a.height) return;
      const { width, height } = el.getBoundingClientRect();
      const GAP = 8;
      const MARGIN = 8;
      let left = a.right + GAP;
      if (left + width > window.innerWidth - MARGIN) {
        const toLeft = a.left - width - GAP;
        left = toLeft >= MARGIN ? toLeft : Math.max(MARGIN, window.innerWidth - width - MARGIN);
      }
      const top = Math.max(MARGIN, Math.min(a.top, window.innerHeight - height - MARGIN));
      // Same spot in, same object out: the ResizeObserver below fires on every
      // size change and a fresh object each time would re-render for nothing.
      setEditPos(prev => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };

    place();
    // The popover is not a fixed-height box: the message/file source toggle swaps
    // a 5-row textarea for a one-line input, the type buttons add a cron hint or
    // a time-range row, and the textarea itself is resize-y. Any of those can
    // grow it past the bottom edge from a position that fit a moment ago, so
    // re-place on its own size, not just on scroll/resize.
    const observer = new ResizeObserver(place);
    if (editPopoverRef.current) observer.observe(editPopoverRef.current);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [editingTask]);

  /**
   * The board's only navigation path — a card click merely selects now, so
   * jumping (and with it clearing `unread`) happens here and in the preview
   * header. Selecting deliberately does NOT mark read: the card would jump out
   * of "pending review" into another group under the cursor, moving the very
   * row the user just clicked.
   */
  const openSession = useCallback((task: ScheduledTask) => {
    onSwitchProject(task.cwd, task.sessionId);
    closeBoard();
  }, [onSwitchProject, closeBoard]);

  const renderActions = (task: ScheduledTask) => (
    confirmDeleteId === task.id ? (
      /* Armed: the whole icon strip is replaced, so the second click cannot land
         on a neighbouring action. The title next to it is `truncate flex-1`, so
         it absorbs the extra width by clipping. */
      <div className="flex-shrink-0 flex items-center gap-1">
        <button
          onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(null); onDelete(task.id); }}
          className="px-2 py-0.5 text-[10px] rounded bg-red-9 text-white hover:bg-red-10"
        >
          {t('common.confirm')}
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(null); }}
          className="px-2 py-0.5 text-[10px] rounded border border-border text-muted-foreground hover:text-foreground"
        >
          {t('common.cancel')}
        </button>
      </div>
    ) : (
    <div className="flex-shrink-0 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 touch:opacity-100 transition-opacity">
      {/* Preview — only a file-backed task has something to show */}
      {task.taskFile && (
        <button
          onClick={(e) => { e.stopPropagation(); setPreviewPath(task.taskFile!); }}
          className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
          title={t('common.preview')}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
        </button>
      )}
      {/* Copy — the path for a file task, the text for a typed one */}
      <button
        onClick={(e) => { e.stopPropagation(); handleCopy(task); }}
        className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
        title={t(task.taskFile ? 'common.copyPath' : 'common.copy')}
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <rect x="9" y="9" width="13" height="13" rx="2" strokeWidth={2} />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
        </svg>
      </button>
      {/* Run immediately */}
      <button
        onClick={(e) => { e.stopPropagation(); onTrigger(task.id); }}
        className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-brand"
        title={t('scheduledTasks.runNow')}
      >
        <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
          <path d="M8 5v14l11-7z" />
        </svg>
      </button>
      {/* Edit */}
      <button
        onClick={(e) => { e.stopPropagation(); editAnchorRef.current = e.currentTarget; setEditingTask(task); }}
        className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
        title={t('common.edit')}
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
        </svg>
      </button>
      {/* Pause/Resume — omitted once completed: resumeTask clears `paused` but not
          `completed`, and updateTask only re-arms a timer when both are false, so
          the button would be a no-op. Re-scheduling goes through Edit instead,
          which does clear `completed` (see scheduledTasksApi dispatchPatch). */}
      {isFinished(task) ? null : task.paused ? (
        <button
          onClick={(e) => { e.stopPropagation(); onResume(task.id); }}
          className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-green-11"
          title={t('scheduledTasks.resume')}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
          </svg>
        </button>
      ) : (
        <button
          onClick={(e) => { e.stopPropagation(); onPause(task.id); }}
          className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-amber-11"
          title={t('scheduledTasks.pause')}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 9v6m4-6v6" />
          </svg>
        </button>
      )}
      {/* Delete — arms the card; the actual delete is the confirm button above */}
      <button
        onClick={(e) => { e.stopPropagation(); setConfirmDeleteId(task.id); }}
        className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-destructive"
        title={t('common.delete')}
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
    )
  );

  /**
   * One task card. Clicking selects it for the right-hand preview — it no longer
   * navigates; that moved to the preview header's "open session" button.
   */
  const renderCard = (task: ScheduledTask) => {
    const isSelected = task.id === selectedId;
    return (
      <div
        key={task.id}
        onClick={() => setSelectedId(task.id)}
        onMouseLeave={() => setConfirmDeleteId(id => (id === task.id ? null : id))}
        className={`group rounded-md px-3 py-2 cursor-pointer transition-colors ${
          isSelected
            ? 'bg-brand/10'
            : task.unread
              ? 'bg-brand/5 hover:bg-hover'
              : 'hover:bg-hover'
        } ${isFinished(task) ? 'opacity-70' : ''}`}
      >
        {/* Engine + status. The project is the group header, so the row no
            longer repeats it; task state is explicit in the status text and the
            result row, so a leading colour dot would duplicate it. */}
        <div className="flex items-center gap-1.5 mb-1">
          <EngineBadge engine={getTaskEngine(task)} tooltip={getEngineTooltip(task)} />
          {/* Status leads, beside the engine: with the project name gone this
              line has room, and the right end is reserved for the hover actions. */}
          <span className="text-[10px] text-muted-foreground flex-1 min-w-0 truncate">
            {getStatusText(task, t)}
          </span>
          <SessionNumberBadge coordinate={sessionNumbers?.[`${task.cwd}\n${task.sessionId}`]} />
          {renderActions(task)}
        </div>

        {/* Task message */}
        <div className="text-xs text-foreground line-clamp-3 mb-1 whitespace-pre-wrap break-words" data-tooltip={getTaskSummary(task)}>
          <CommandText text={getTaskSummary(task)} matchLine={matchCommandLine} variant="chip" />
        </div>

        {/* Schedule + next fire */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{formatType(task, t)}</span>
          <span>·</span>
          {/* A completed task keeps a stale `nextFireTime` from its last arming,
              so it must never be rendered as a countdown. */}
          <span className="flex-shrink-0">
            {task.firingSince
              ? t('scheduledTasks.inFlight')
              : isFinished(task)
              ? resultText(task, t)
              : task.paused
                ? t('scheduledTasks.paused')
                : formatNextFire(task.nextFireTime, t)}
          </span>
          {!isFinished(task) && !task.firingSince && task.lastFiredAt && (
            <>
              <span>·</span>
              <span className="flex-shrink-0">
                {t('scheduledTasks.lastResult')}:{' '}
                {task.lastResult === 'success' ? '✓' : task.lastResult === 'interrupted' ? t('scheduledTasks.interrupted') : '✗'}
              </span>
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

      {/* Task board */}
      {isOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-scrim" onClick={closeBoard} />

          {/* Modal */}
          <div className={MODAL_SHELL_CLASS}>
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t('scheduledTasks.title')}</h2>
                {activeTasks.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {t('scheduledTasks.activeCount', { running: runningCount })}
                    {activeTasks.length - runningCount > 0
                      ? ` · ${t('scheduledTasks.pausedCount', { paused: activeTasks.length - runningCount })}`
                      : ''}
                  </span>
                )}
              </div>
              <button
                onClick={closeBoard}
                className="p-1 text-foreground-subtle hover:text-foreground hover:bg-hover rounded transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Content — grouped task list on the left, transcript on the right */}
            <div className="flex-1 flex min-h-0">
              {tasks.length === 0 ? (
                <div className="flex-1 flex items-center justify-center">
                  <div className="text-xs text-muted-foreground">{t('scheduledTasks.noScheduledTasks')}</div>
                </div>
              ) : (
                <>
                  {/* Left: one card per project, tasks in status order inside it.
                      Fixed width because the right pane renders real message bubbles
                      (code blocks, tool calls) and needs the remaining space. Below
                      `md` the preview is dropped and the list takes the full width. */}
                  {/* Keep padding off the scroll node. A sticky child uses the
                      scrollport's padding edge as its inset, which left a strip
                      of old cards visible above the group label while scrolling. */}
                  <div className="w-full md:w-[360px] min-h-0 flex-shrink-0 md:border-r border-border overflow-y-auto">
                    <div className="p-3 space-y-3">
                      {groups.map((group) => {
                        const pending = group.items.filter(isPendingReview).length;
                        return (
                          /* One card per project. No overflow-hidden here: it would
                             make the card the sticky header's scroll container. */
                          <div key={group.cwd} className="rounded-lg border border-border">
                            <ProjectGroupHeader cwd={group.cwd} projectOrder={projectOrder} currentCwd={currentCwd}>
                              {pending > 0 && (
                                <span className="text-orange-11">· {t('scheduledTasks.pendingCount', { count: pending })}</span>
                              )}
                              <span className="ml-auto tabular-nums text-foreground-subtle">{group.items.length}</span>
                            </ProjectGroupHeader>
                            <div className="p-1 space-y-0.5">
                              {group.items.map((task) => renderCard(task))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right: the selected task's session transcript */}
                  <div className="hidden md:flex flex-1 min-w-0">
                    {selectedTask ? (
                      <ScheduledTaskPreview
                        // Remount per task: the preview's transcript, fingerprint
                        // and scroll position only make sense for one session, so
                        // the key does the resetting instead of in-component code.
                        key={selectedTask.id}
                        task={selectedTask}
                        onOpenSession={() => openSession(selectedTask)}
                      />
                    ) : (
                      <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground">
                        {t('scheduledTasks.selectTaskHint')}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Task file preview — z-[80] clears the board (z-[70]) but stays under the
          edit dialog (z-[100]); Portal renders to <body>, so without this it
          would land beneath the board that opened it. cwd is the file's own
          directory, NOT task.cwd: a task file may live outside that project. */}
      {previewPath && previewContent !== null && (
        <MdPreviewModal
          filePath={previewPath}
          content={previewContent}
          cwd={previewPath.slice(0, Math.max(0, previewPath.lastIndexOf('/')))}
          onClose={closePreview}
          zClassName="z-[80]"
        />
      )}

      {/* Edit popover — anchored to the row's Edit button, matching the create
          flow's popover from ChatInput. No scrim: ScheduleTaskPopover closes
          itself on an outside mousedown, and a scrim here would make the board
          behind it unscrollable while the popover tracks it. */}
      {editingTask && (
        <div
          ref={editPopoverRef}
          className="fixed z-[100]"
          style={{ top: editPos?.top ?? 0, left: editPos?.left ?? 0, visibility: editPos ? 'visible' : 'hidden' }}
        >
          <ScheduleTaskPopover
            onClose={closeEdit}
            onCreate={() => {}}
            editTask={{
              id: editingTask.id,
              message: editingTask.message,
              taskFile: editingTask.taskFile,
              type: editingTask.type,
              delayMinutes: editingTask.delayMinutes,
              intervalMinutes: editingTask.intervalMinutes,
              activeFrom: editingTask.activeFrom,
              activeTo: editingTask.activeTo,
              startAt: editingTask.startAt,
              cron: editingTask.cron,
            }}
            onUpdate={(id, params) => {
              onUpdateTask(id, params);
              closeEdit();
            }}
          />
        </div>
      )}
    </>
  );
}
