/**
 * Which `system/task_notification` frames are addressed to the MAIN thread.
 *
 * The SDK streams task events from every depth: a sub-agent's own shells, monitors and
 * sub-agents report on the same stream as the main thread's. The CLI, however, only delivers
 * a notification to the main thread when the launcher is the main thread or is gone — while
 * the launching sub-agent is still running, the notification goes to that sub-agent and the
 * main model never sees it. Rendering every idle-time notification as a system row therefore
 * shows the main chat a stream of a grandchild's Bash completions that exist nowhere in the
 * main transcript (and vanish on reload).
 *
 * `task_notification` carries no lineage, but `task_started` does (`parent_task_id`), so we
 * remember each task's launcher and which tasks have ended, and suppress a notification only
 * when its launcher is a task we saw start and have not seen end. An unknown launcher counts
 * as no launcher (as the SDK advises), so a page that joined mid-run keeps today's behaviour.
 */

import type { StreamEvent } from './applyStreamEvent';

export interface TaskLineage {
  /** Feed every `system/task_*` event, in stream order. */
  observe(ev: StreamEvent): void;
  /** True when this task_notification would reach the main thread rather than a live launcher. */
  reportsToMain(ev: StreamEvent): boolean;
}

export function createTaskLineage(): TaskLineage {
  const parentOf = new Map<string, string>();
  const started = new Set<string>();
  const ended = new Set<string>();

  return {
    observe(ev) {
      if (ev.type !== 'system' || !ev.task_id) return;
      if (ev.subtype === 'task_started') {
        started.add(ev.task_id);
        if (ev.parent_task_id) parentOf.set(ev.task_id, ev.parent_task_id);
      } else if (ev.subtype === 'task_notification') {
        ended.add(ev.task_id);
      }
    },
    reportsToMain(ev) {
      const parent = ev.task_id ? parentOf.get(ev.task_id) : undefined;
      if (!parent || !started.has(parent)) return true;
      return ended.has(parent);
    },
  };
}
