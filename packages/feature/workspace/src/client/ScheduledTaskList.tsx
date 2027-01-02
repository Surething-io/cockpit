'use client';

import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useWebSocket, type SessionNumberStatus } from '@cockpit/shared-ui';
import {
  EngineBadge,
  GLOBAL_STATE_FEED_URL,
  SessionNumberBadge,
  formatNextFire,
  formatTaskSchedule,
  getTaskEngine,
  getTaskEngineTooltip,
  getTaskSummary,
  isTaskFinished,
  taskInFlightText,
  taskResultText,
  useScheduledTasks,
  type ScheduledTask,
} from '@cockpit/feature-agent';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { isTaskListMessage } from './projectSidebarMessages';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

const projectName = (cwd: string) => pathBaseName(cwd);

/**
 * Scheduled tasks for the column's task scope, fetched in this iframe (the list
 * is small). Kept fresh the way the sidebar panel is: a task push on
 * the global-state socket this page already holds (same URL, so no extra
 * socket), plus SCHEDULED_TASKS_CHANGED — which useScheduledTasks listens for
 * and the workspace relays from the other project iframes.
 */
export function useColumnScheduledTasks(): ScheduledTask[] {
  const { tasks, reload } = useScheduledTasks();
  const onMessage = useCallback((msg: unknown) => {
    if (isTaskListMessage(msg)) reload();
  }, [reload]);
  useWebSocket({ url: GLOBAL_STATE_FEED_URL, onMessage });
  return tasks;
}

function openSession(task: ScheduledTask) {
  publishTopic(Topics.OpenProject, { cwd: task.cwd, sessionId: task.sessionId, switchToAgent: true, keepRecency: true });
}

/** Run state for the round chip: a started run spins (a queued one has not), an unread result is orange. */
function chipStatus(task: ScheduledTask): SessionNumberStatus {
  if (task.firingSince && !task.queuedSince) return 'loading';
  return task.unread ? 'unread' : 'normal';
}

/** The "when" label: queued or in flight, last result once finished, paused, or the next fire. */
function whenLabel(task: ScheduledTask, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (task.firingSince) return taskInFlightText(task, t);
  if (isTaskFinished(task)) return taskResultText(task, t);
  if (task.paused) return t('scheduledTasks.paused');
  return formatNextFire(task.nextFireTime, t, task.timeZone);
}

/** Same precedence as whenLabel: a run in flight or a result outranks paused. */
function showsPaused(task: ScheduledTask): boolean {
  return !!task.paused && !task.firingSince && !isTaskFinished(task);
}

interface ScheduledTaskListProps {
  /** Already ordered (orderScheduledTasks) and filtered. */
  tasks: ScheduledTask[];
  filtered: boolean;
  numbers: Record<string, string>;
  currentCwd?: string;
  activeSessionId?: string;
  collapsed: boolean;
}

/**
 * The task scope of the session column: the task board's list, flat and in
 * the session rows' layout — engine, instruction, next fire / result, the
 * target session's "project.session" coordinate (spinning while a run is in
 * flight, orange for an unread result), then project and schedule. A click
 * opens the task's session, which also marks its result read; pausing,
 * editing and deleting stay on the board.
 */
export const ScheduledTaskList = memo(function ScheduledTaskList({ tasks, filtered, numbers, currentCwd, activeSessionId, collapsed }: ScheduledTaskListProps) {
  const { t } = useTranslation();
  if (tasks.length === 0) {
    if (collapsed) return null;
    return (
      <div className="px-2 py-6 text-center text-xs text-muted-foreground">
        {t(filtered ? 'tabBar.noMatchingTasks' : 'scheduledTasks.noScheduledTasks')}
      </div>
    );
  }
  return (
    <>
      {tasks.map((task) => {
        const coordinate = numbers[`${task.cwd}\n${task.sessionId}`];
        const status = chipStatus(task);
        const statusLabel = status === 'loading' ? t('scheduledTasks.inFlight') : status === 'unread' ? t('sessions.done') : undefined;
        const isActive = task.cwd === currentCwd && task.sessionId === activeSessionId;
        const summary = getTaskSummary(task);
        if (collapsed) {
          const label = `${projectName(task.cwd)} · ${summary}`;
          return (
            <button
              key={task.id}
              type="button"
              onClick={() => openSession(task)}
              data-tooltip={label}
              aria-label={label}
              aria-current={isActive ? 'true' : undefined}
              data-active={isActive || undefined}
              className={`flex w-full items-center justify-center py-1.5 rounded-md transition-colors ${isActive ? 'bg-brand/10' : 'hover:bg-hover'}`}
            >
              <SessionNumberBadge sessionNumber={coordinate?.split('.')[1] ?? '·'} status={status} statusLabel={statusLabel} />
            </button>
          );
        }
        return (
          <div
            key={task.id}
            role="button"
            tabIndex={0}
            data-active={isActive || undefined}
            onClick={() => openSession(task)}
            onKeyDown={(e) => { if (e.key === 'Enter') openSession(task); }}
            className={`rounded-md px-2 py-1.5 cursor-pointer transition-colors ${
              isActive ? 'bg-brand/10' : task.unread ? 'bg-brand/5 hover:bg-hover' : 'hover:bg-hover'
            } ${isTaskFinished(task) ? 'opacity-70' : ''}`}
          >
            <div className="flex items-center gap-1.5">
              <EngineBadge engine={getTaskEngine(task)} tooltip={getTaskEngineTooltip(task)} />
              <span className="flex-1 min-w-0 truncate text-sm text-foreground" data-tooltip={summary}>{summary}</span>
              <span className={`text-[10px] flex-shrink-0 ${showsPaused(task) ? 'text-amber-11' : 'text-muted-foreground'}`}>{whenLabel(task, t)}</span>
              <SessionNumberBadge
                coordinate={coordinate}
                sessionNumber={coordinate ? undefined : '·'}
                status={status}
                statusLabel={statusLabel}
              />
            </div>
            <div className="text-xs text-muted-foreground truncate mt-0.5 pl-[22px]" data-tooltip={task.cwd}>
              <span className={task.cwd === currentCwd ? 'text-brand/80' : 'text-muted-foreground/70'}>{projectName(task.cwd)}</span>
              {' · '}
              {formatTaskSchedule(task, t)}
            </div>
          </div>
        );
      })}
    </>
  );
});
