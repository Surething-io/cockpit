import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ScheduledTask } from './scheduledTasks';

let home: string;
let api: typeof import('./api/scheduled-tasks');
let next: typeof import('./scheduledTasks').getNextCronTime;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-task-zone-'));
  vi.stubEnv('COCKPIT_HOME', home);
  ({ getNextCronTime: next } = await import('./scheduledTasks'));
  api = await import('./api/scheduled-tasks');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const weekdays = '30 16 * * 1-5';
const shanghai = 'Asia/Shanghai';
const la = 'America/Los_Angeles';

describe('cron wall time', () => {
  it.each([
    ['2027-03-12', '2027-03-15'],
    ['2027-11-05', '2027-11-08'],
  ])('keeps Beijing 16:30 over the weekend starting %s', (fri, mon) => {
    const friday = new Date(fri + 'T08:30:00Z');
    expect(next(weekdays, friday, shanghai)).toBe(Date.parse(mon + 'T08:30:00Z'));
  });

  it('matches weekdays in the task calendar even when UTC is still Sunday', () => {
    expect(next('0 1 * * 1', new Date('2027-03-14T16:59:59Z'), shanghai))
      .toBe(Date.parse('2027-03-14T17:00:00Z'));
  });

  it('follows the selected zone through DST and skips missing minutes', () => {
    const before = new Date('2027-03-14T09:59:59Z');
    expect(next('30 2 * * *', before, la)).toBe(Date.parse('2027-03-15T09:30Z'));
    expect(next('0 3 * * *', before, la)).toBe(Date.parse('2027-03-14T10:00Z'));
  });

  it('uses only the first instance of a repeated minute', () => {
    const first = next('30 1 * * *', new Date('2027-11-07T07:59Z'), la);
    expect(first).toBe(Date.parse('2027-11-07T08:30Z'));
    expect(next('30 1 * * *', new Date(first), la)).toBe(Date.parse('2027-11-08T09:30Z'));
    expect(next('30 1 * * *', new Date('2027-11-07T09:10Z'), la)).toBe(Date.parse('2027-11-08T09:30Z'));
  });

  it('stops stepping at the end of an hour range', () => {
    expect(next('0 9-12/2 * * *', new Date('2027-03-15T11:00Z'), 'UTC'))
      .toBe(Date.parse('2027-03-16T09:00Z'));
  });

  it('keeps the server calendar for existing tasks', () => {
    expect(next(weekdays, new Date(2027, 2, 12, 16, 30))).toBe(new Date(2027, 2, 15, 16, 30).getTime());
  });
});

const req = (method: string, body: unknown) =>
  new Request('http://localhost/api/scheduled-tasks', { method, body: JSON.stringify(body) });
const create = (timeZone: string) => api.POST(req('POST', {
  cwd: home, engine: 'codex', message: 'probe', type: 'cron', cron: weekdays, timeZone,
}));

describe('task time zone API', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('resumes an expired schedule in its own zone after the host DST change', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-12T07:00Z') });
    const { task } = await (await create(shanghai)).json() as { task: ScheduledTask };
    try {
      await api.PATCH(req('PATCH', { id: task.id, action: 'pause' }));
      vi.setSystemTime(new Date('2027-03-15T07:00Z'));
      const res = await api.PATCH(req('PATCH', { id: task.id, action: 'resume' }));
      expect((await res.json()).task).toMatchObject({
        timeZone: shanghai, nextFireTime: Date.parse('2027-03-15T08:30Z'), paused: false,
      });
    } finally {
      await api.DELETE(req('DELETE', { id: task.id }));
    }
  });

  it('rejects unknown names on creation', async () => {
    expect((await create('Mars/Olympus')).status).toBe(400);
  });

  it('recomputes partial edits and clears the zone on reset or type change', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-15T07:00Z') });
    const { task } = await (await create(shanghai)).json() as { task: ScheduledTask };
    const edit = (fields: object) => api.PATCH(req('PATCH', { id: task.id, action: 'update', fields }));
    const update = async (fields: object) => {
      const res = await edit(fields);
      expect(res.status).toBe(200);
      return (await res.json()).task as ScheduledTask;
    };
    try {
      expect(task.timeZone).toBe(shanghai);
      expect(task.nextFireTime).toBe(Date.parse('2027-03-15T08:30Z'));
      expect((await edit({ timeZone: 'Bad/Zone' })).status).toBe(400);
      expect((await update({ timeZone: la })).nextFireTime).toBe(Date.parse('2027-03-15T23:30Z'));
      expect((await update({ type: 'cron', cron: '0 9 * * *' })).nextFireTime).toBe(Date.parse('2027-03-15T16:00Z'));
      expect(await update({ timeZone: null })).not.toHaveProperty('timeZone');
      await update({ timeZone: shanghai });
      expect(await update({ type: 'once', delayMinutes: 90 })).not.toHaveProperty('timeZone');
      expect((await edit({ timeZone: shanghai })).status).toBe(400);
    } finally {
      await api.DELETE(req('DELETE', { id: task.id }));
    }
  });
});

it('rejects malformed schedules and schedules with no matching date on both create and edit', async () => {
  const { task } = await (await create(shanghai)).json();
  try {
    for (const cron of ['wrong', '*/0 * * * *', '0 9 31 2 *']) {
      expect((await api.POST(req('POST', { cwd: home, engine: 'codex', type: 'cron', cron, message: 'Test' }))).status).toBe(400);
      expect((await api.PATCH(req('PATCH', { id: task.id, action: 'update', fields: { cron } }))).status).toBe(400);
    }
  } finally {
    await api.DELETE(req('DELETE', { id: task.id }));
  }
});
