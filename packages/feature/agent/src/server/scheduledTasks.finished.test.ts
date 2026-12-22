/**
 * Pause and resume act on a schedule; a finished task has none left. Both are
 * refused (400) instead of reporting success and changing nothing, and an edit
 * that sets a schedule is what brings the task back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ScheduledTask } from './scheduledTasks';

let home: string;
let api: typeof import('./api/scheduled-tasks');
let manager: typeof import('./scheduledTasks')['scheduledTaskManager'];

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-task-finished-'));
  vi.stubEnv('COCKPIT_HOME', home);
  api = await import('./api/scheduled-tasks');
  manager = (await import('./scheduledTasks')).scheduledTaskManager;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const send = (method: string, body: unknown) =>
  new Request('http://localhost/api/scheduled-tasks', { method, body: JSON.stringify(body) });
const act = (id: string, action: string, fields?: object) => api.PATCH(send('PATCH', { id, action, fields }));

describe('a finished task', () => {
  it('cannot be paused or resumed, only rescheduled', async () => {
    const res = await api.POST(send('POST', { cwd: home, engine: 'codex', message: 'probe', type: 'once', delayMinutes: 60 }));
    expect(res.status).toBe(200);
    const { id } = (await res.json()).task as ScheduledTask;
    try {
      // Before it finishes, both work.
      expect((await act(id, 'pause')).status).toBe(200);
      expect((await act(id, 'resume')).status).toBe(200);

      await manager.updateTask(id, { completed: true });
      for (const action of ['pause', 'resume']) {
        const refused = await act(id, action);
        expect(refused.status, action).toBe(400);
        expect((await refused.json()).error).toContain('edit');
      }
      const stored = (await manager.getTasks()).find(t => t.id === id)!;
      expect(stored).toMatchObject({ completed: true, paused: false });

      // A new schedule clears `completed`, and pause works again.
      expect((await act(id, 'update', { type: 'once', delayMinutes: 30 })).status).toBe(200);
      expect((await act(id, 'pause')).status).toBe(200);
    } finally {
      await api.DELETE(send('DELETE', { id }));
    }
  });

  it('is refused exactly when the panel disables the button (one shared rule)', async () => {
    const { canPauseOrResume } = await import('../shared/taskLifecycle');
    const { store } = manager as unknown as { store: { update(id: string, f: (t: ScheduledTask) => ScheduledTask): Promise<unknown> } };
    const states: Array<Partial<ScheduledTask>> = [
      {},
      { paused: true },
      { completed: true },
      { completed: true, firingSince: Date.now() }, // a once task whose run is in flight
    ];
    for (const state of states) {
      const res = await api.POST(send('POST', { cwd: home, engine: 'codex', message: 'probe', type: 'once', delayMinutes: 60 }));
      const { id } = (await res.json()).task as ScheduledTask;
      try {
        await store.update(id, (t) => ({ ...t, ...state }));
        const stored = (await manager.getTasks()).find(t => t.id === id)!;
        const accepted = (await act(id, stored.paused ? 'resume' : 'pause')).status === 200;
        expect(accepted, JSON.stringify(state)).toBe(canPauseOrResume(stored));
      } finally {
        await api.DELETE(send('DELETE', { id }));
      }
    }
  });
});
