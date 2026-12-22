import type { GlobalSession } from '@cockpit/feature-agent';

/**
 * Whether a global-state message means the task list changed: a run fired or
 * finished (`task-fired`), or a `cockpit task` command changed a task
 * (`tasks-changed`, server.mjs) — the CLI has no browser frame to publish
 * ScheduledTasksChanged from. Every view that holds the list asks here.
 */
export function isTaskListMessage(message: unknown): boolean {
  const type = (message as { type?: string } | null | undefined)?.type;
  return type === 'task-fired' || type === 'tasks-changed';
}

/** The global-state socket also carries title and project notifications. */
export function handleProjectSidebarMessage(
  message: unknown,
  onSessions: (sessions: GlobalSession[]) => void,
  onTasksChanged: () => void,
): void {
  if (!message || typeof message !== 'object') return;
  const parsed = message as { type?: string; data?: { sessions?: GlobalSession[] } };
  if (isTaskListMessage(message)) {
    onTasksChanged();
    return;
  }
  if (parsed.type !== 'global-state' || !Array.isArray(parsed.data?.sessions)) return;
  onSessions(parsed.data.sessions);
}
