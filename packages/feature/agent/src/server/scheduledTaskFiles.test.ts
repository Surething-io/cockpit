/**
 * /api/scheduled-tasks/files — the Tasks board's Files tab. The folder comes
 * from the task's own prompt file, reads stay inside it, and a task that sends
 * a plain message has no folder.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let home: string;
let api: typeof import('./api/scheduled-tasks');
let files: typeof import('./api/scheduledTaskFiles');

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-task-files-'));
  vi.stubEnv('COCKPIT_HOME', home);
  api = await import('./api/scheduled-tasks');
  files = await import('./api/scheduledTaskFiles');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const create = async (fields: object) => {
  const res = await api.POST(new Request('http://localhost/api/scheduled-tasks', {
    method: 'POST',
    body: JSON.stringify({ cwd: home, engine: 'codex', type: 'cron', cron: '0 9 * * *', ...fields }),
  }));
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.task as { id: string };
};
const get = (query: string) => files.GET(new Request(`http://localhost/api/scheduled-tasks/files?${query}`));

describe('a task folder', () => {
  it('lists and reads the folder of the prompt file, and nothing outside it', async () => {
    const folder = join(home, 'tasks', 'daily');
    mkdirSync(join(folder, 'notes'), { recursive: true });
    writeFileSync(join(folder, 'TASK.md'), '# Daily\n');
    writeFileSync(join(folder, 'notes', 'log.md'), 'ran\n');
    writeFileSync(join(home, 'secret.txt'), 'no\n');
    const task = await create({ taskFile: join(folder, 'TASK.md') });

    const listing = await (await get(`id=${task.id}`)).json();
    expect(listing.dir).toBe(folder);
    // The board takes the folder and entry name from the task list, split by the
    // same server rule — it never splits the path itself.
    const listed = (await (await api.GET(new Request('http://localhost/api/scheduled-tasks'))).json())
      .tasks.find((t: { id: string }) => t.id === task.id);
    expect(listed).toMatchObject({ taskDir: folder, taskEntry: 'TASK.md' });
    expect(listing.files.map((f: { path: string }) => f.path).sort()).toEqual(['TASK.md', 'notes/log.md']);

    const read = await (await get(`id=${task.id}&path=notes/log.md`)).json();
    expect(read).toMatchObject({ kind: 'text', content: 'ran\n' });
    expect((await get(`id=${task.id}&path=../../secret.txt`)).status).toBe(400);
  });

  it('has none for a task that sends a message, or an unknown id', async () => {
    const task = await create({ message: 'probe' });
    expect((await get(`id=${task.id}`)).status).toBe(404);
    expect((await get('id=nope')).status).toBe(404);
    expect((await get('')).status).toBe(400);
  });
});
