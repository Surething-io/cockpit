/**
 * A task made without a chat tab (`cockpit task add`, PDR-0004) runs in a
 * session of its own: the route gives it a session id nothing has used yet —
 * the first fire then starts a fresh session and binds the task to it, the path
 * scheduledTasks.rebind.test.ts covers — and requires the engine it cannot
 * inherit. Every write answers with the board link.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let home: string;
let api: typeof import('./api/scheduled-tasks');
const req = (method: string, body: unknown) =>
  new Request('http://localhost/api/scheduled-tasks', { method, body: JSON.stringify(body) });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-own-session-'));
  process.env.COCKPIT_HOME = home;
  writeFileSync(join(home, 'scheduled-tasks.json'), '[]');
  api = await import('./api/scheduled-tasks');
});
afterAll(() => { rmSync(home, { recursive: true, force: true }); delete process.env.COCKPIT_HOME; });

const later = { type: 'once', delayMinutes: 600, message: 'probe' };

describe('scheduled tasks without a chat tab', () => {
  it('needs an engine when there is no session to inherit one from', async () => {
    const res = await api.POST(req('POST', { cwd: home, ...later }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('engine');
  });

  it('gets a session of its own, and links to its project until that session exists', async () => {
    const res = await api.POST(req('POST', { cwd: home, engine: 'codex', ...later }));
    expect(res.status).toBe(200);
    const { task, link } = await res.json() as { task: { id: string; tabId: string; sessionId: string; engine: string }; link: string };
    expect(task.tabId).toBe('cli');
    expect(task.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(task.engine).toBe('codex');
    expect(link).toBe(`/project?cwd=${encodeURIComponent(home)}`);

    const paused = await (await api.PATCH(req('PATCH', { id: task.id, action: 'pause' }))).json() as { link?: string };
    expect(paused.link).toBe(link);
    const removed = await (await api.DELETE(req('DELETE', { id: task.id }))).json() as { link?: string };
    expect(removed.link).toBe(link);
  });

  it('continuing a session links to it', async () => {
    const sid = '0198abcd-1234-5678-9abc-0123456789ab';
    const res = await api.POST(req('POST', { cwd: home, tabId: 't1', sessionId: sid, ...later }));
    const { task, link } = await res.json() as { task: { id: string; tabId: string }; link: string };
    expect(task.tabId).toBe('t1');
    expect(link).toContain(`sessionId=${sid}`);
    await api.DELETE(req('DELETE', { id: task.id }));
  });

  it('an edit that changes the schedule type drops the old type\'s fields', async () => {
    const res = await api.POST(req('POST', {
      cwd: home, engine: 'claude', type: 'interval', intervalMinutes: 120, activeFrom: '09:00', activeTo: '18:00', message: 'probe',
    }));
    const { task } = await res.json() as { task: { id: string } };
    const edited = await (await api.PATCH(req('PATCH', { id: task.id, action: 'update', fields: { type: 'cron', cron: '0 9 * * 1' } }))).json() as {
      task: Record<string, unknown>;
    };
    expect(edited.task).toMatchObject({ type: 'cron', cron: '0 9 * * 1' });
    expect(edited.task).not.toHaveProperty('intervalMinutes');
    expect(edited.task).not.toHaveProperty('activeFrom');
    expect(edited.task).not.toHaveProperty('activeTo');
    await api.DELETE(req('DELETE', { id: task.id }));
  });
});
