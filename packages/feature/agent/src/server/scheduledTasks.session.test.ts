/**
 * A task is one session and one schedule (PDR-0006). Two rules keep that true:
 *
 * - Whether a run carries the session's earlier turns is the session's own "No
 *   history context" toggle, read at fire time. A task can set it when it is
 *   created or edited; it is never a field of the task.
 * - Engine and model are the session's. A run uses the model its session has
 *   recorded; another engine means another session, and the old session and
 *   its history stay where they were.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ScheduledTask } from './scheduledTasks';

let home: string;
let api: typeof import('./api/scheduled-tasks');
let toggle: (cwd: string, sessionId: string) => Promise<boolean>;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-task-session-'));
  vi.stubEnv('COCKPIT_HOME', home);
  api = await import('./api/scheduled-tasks');
  const { readJsonFile, getSessionFilePath } = await import('@cockpit/shared-utils');
  toggle = async (cwd, sessionId) =>
    (await readJsonFile<{ noHistories?: Record<string, boolean> }>(getSessionFilePath(cwd), {})).noHistories?.[sessionId] === true;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const req = (method: string, body: unknown) =>
  new Request('http://localhost/api/scheduled-tasks', { method, body: JSON.stringify(body) });
const create = async (fields: object) => {
  const res = await api.POST(req('POST', { cwd: home, message: 'probe', type: 'cron', cron: '0 9 * * *', ...fields }));
  expect(res.status).toBe(200);
  return (await res.json()).task as ScheduledTask;
};
const edit = (id: string, fields: object) => api.PATCH(req('PATCH', { id, action: 'update', fields }));
const listed = async (id: string) =>
  ((await (await api.GET(new Request('http://localhost/api/scheduled-tasks'))).json()).tasks as Array<ScheduledTask & { noHistory: boolean }>)
    .find(t => t.id === id)!;

describe('a task and its session', () => {
  it('starts its own session with No history context on when asked, and reports it', async () => {
    const task = await create({ engine: 'codex', noHistory: true });
    try {
      expect(task).not.toHaveProperty('noHistory');
      expect(await toggle(home, task.sessionId)).toBe(true);
      expect((await listed(task.id)).noHistory).toBe(true);
      expect((await edit(task.id, { noHistory: false })).status).toBe(200);
      expect(await toggle(home, task.sessionId)).toBe(false);
      expect((await listed(task.id)).noHistory).toBe(false);
      expect((await edit(task.id, { noHistory: 'yes' })).status).toBe(400);
      expect((await api.POST(req('POST', { cwd: home, engine: 'codex', message: 'x', type: 'cron', cron: '0 9 * * *', noHistory: 1 }))).status).toBe(400);
    } finally {
      await api.DELETE(req('DELETE', { id: task.id }));
    }
  });

  it('takes its engine and model from its session: never set on their own, and the session\'s model is what runs', async () => {
    const task = await create({ engine: 'codex', model: 'gpt-x', tabId: 'tab-1', sessionId: 'chat-session', noHistory: true });
    try {
      // Not task settings.
      expect((await edit(task.id, { engine: 'claude' })).status).toBe(400);
      expect((await edit(task.id, { model: 'gpt-y' })).status).toBe(400);

      // The session's model, as its chat tab persists it, wins at fire time and on the board.
      const { taskRunModel } = await import('./scheduledTasks');
      const { mutateJsonFile, getSessionFilePath } = await import('@cockpit/shared-utils');
      // The model picked at creation runs until the session records one of its own.
      expect(await taskRunModel(task, 'codex')).toBe('gpt-x');
      await mutateJsonFile<Record<string, Record<string, string>>>(getSessionFilePath(home), {}, (state) => ({
        ...state, codexModels: { ...state.codexModels, 'chat-session': 'gpt-chat' },
      }));
      expect(await taskRunModel(task, 'codex')).toBe('gpt-chat');
      expect((await listed(task.id)).model).toBe('gpt-chat');

      // An explicit toggle edits the session's own setting.
      expect((await edit(task.id, { noHistory: false })).status).toBe(200);
      expect(await toggle(home, 'chat-session')).toBe(false);
    } finally {
      await api.DELETE(req('DELETE', { id: task.id }));
    }
  });

  it('runs the model picked at creation on every engine, until its session records its own', async () => {
    const { ENGINE_IDS } = await import('./engines/registry');
    const { recordSessionModel } = await import('./engines/sessionModel');
    const { taskRunModel } = await import('./scheduledTasks');
    for (const engine of ENGINE_IDS) {
      const task = await create({ engine, model: `${engine}-picked` });
      try {
        expect(task.model, engine).toBe(`${engine}-picked`);
        expect(await taskRunModel(task, engine), engine).toBe(`${engine}-picked`);
        await recordSessionModel(engine, task.cwd, task.sessionId, `${engine}-session`);
        expect(await taskRunModel(task, engine), engine).toBe(`${engine}-session`);
      } finally {
        await api.DELETE(req('DELETE', { id: task.id }));
      }
    }
  });

  it('moves onto any existing session, which brings its project, engine and model', async () => {
    const { dispatchPatchEff } = await import('../effect/scheduledTasksApi');
    const { Effect } = await import('effect');
    const task = await create({ engine: 'codex', model: 'gpt-x', noHistory: true });
    try {
      // What the route hands on once it has looked the session up (rebindTargetEff).
      const other = join(home, 'other-project');
      const bound = (await Effect.runPromise(dispatchPatchEff({
        id: task.id, action: 'update', fields: { sessionId: 'chat-2', cwd: other, engine: 'claude', tabId: 'cli' },
      }))).task!;
      expect(bound).toMatchObject({ sessionId: 'chat-2', cwd: other, engine: 'claude', tabId: 'session', unread: false });
      expect(bound.model).toBeUndefined();
      expect(bound.lastResult).toBeUndefined();
      // That session has its own toggle; the old one keeps the task's.
      expect(await toggle(other, 'chat-2')).toBe(false);
      expect(await toggle(home, task.sessionId)).toBe(true);

      // cwd and tabId only ever follow the session.
      const ignored = (await (await edit(task.id, { cwd: '/elsewhere', tabId: 'x' })).json()).task as ScheduledTask;
      expect(ignored).toMatchObject({ cwd: other, tabId: 'session' });

      expect((await edit(task.id, { sessionId: '' })).status).toBe(400);
      // A session nobody has: refused before anything changes.
      expect((await edit(task.id, { sessionId: 'no-such-session-0000' })).status).toBe(404);
    } finally {
      await api.DELETE(req('DELETE', { id: task.id }));
    }
  });
});
