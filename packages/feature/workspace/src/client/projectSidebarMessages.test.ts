import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GlobalSession } from '@cockpit/feature-agent';
import { handleProjectSidebarMessage, isTaskListMessage } from './projectSidebarMessages';

const sessions: GlobalSession[] = [
  { cwd: '/project-a', sessionId: 'a', status: 'loading', lastActive: 1 },
  { cwd: '/project-b', sessionId: 'b', status: 'unread', lastActive: 2 },
];

describe('project sidebar global-state messages', () => {
  it('preserves all project sessions when an unopened session refreshes its title', () => {
    let current: GlobalSession[] = [];
    const update = vi.fn((snapshot: GlobalSession[]) => { current = snapshot; });
    const reload = vi.fn();
    handleProjectSidebarMessage({ type: 'global-state', data: { sessions } }, update, reload);
    handleProjectSidebarMessage({ type: 'session-title-changed', data: {
      cwd: '/project-a', sessionId: 'a', title: 'Delegated session', titleRevision: 1,
    } }, update, reload);

    expect(current).toBe(sessions);
    expect(update).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('accepts an explicitly empty global snapshot', () => {
    const update = vi.fn();
    handleProjectSidebarMessage({ type: 'global-state', data: { sessions: [] } }, update, vi.fn());
    expect(update).toHaveBeenCalledExactlyOnceWith([]);
  });

  it.each(['task-fired', 'tasks-changed'])('reloads scheduled tasks on %s without replacing the session snapshot', (type) => {
    const update = vi.fn();
    const reload = vi.fn();
    handleProjectSidebarMessage({ type, data: { sessions: [] } }, update, reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });

  it('knows every task push server.mjs sends (a push nobody handles leaves the board stale)', () => {
    const server = readFileSync(join(__dirname, '../../../../../server.mjs'), 'utf8');
    const sent = [...server.matchAll(/broadcastToGlobalState\(\{ type: '([^']+)'/g)].map((m) => m[1]);
    const taskPushes = sent.filter((type) => type.includes('task'));
    expect(taskPushes.sort()).toEqual(['task-fired', 'tasks-changed']);
    for (const type of taskPushes) expect(isTaskListMessage({ type }), type).toBe(true);
  });

  it.each([
    null, undefined, 'invalid',
    { type: 'ping' },
    { type: 'project-state-changed', cwd: '/project-a' },
    { type: 'unknown', data: { sessions: [] } },
    { data: { sessions: [] } },
    { type: 'global-state' },
    { type: 'global-state', data: {} },
    { type: 'global-state', data: { sessions: null } },
    { type: 'global-state', data: { sessions: {} } },
  ])('ignores unrelated or malformed messages: %j', (message) => {
    const update = vi.fn();
    const reload = vi.fn();
    handleProjectSidebarMessage(message, update, reload);
    expect(update).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
