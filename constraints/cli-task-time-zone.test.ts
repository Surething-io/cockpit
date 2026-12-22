import { afterEach, expect, it } from 'vitest';
import { cleanupAll, runCli, startStub } from './cliHarness';

afterEach(cleanupAll);

it('sends the zone on create and allows a zone-only edit or explicit reset', async () => {
  const { port, hits } = await startStub();
  const cron = '30 16 * * 1-5';
  const id = 'task-1-probe';
  const add = await runCli(['task', 'add', '--cron', cron, '--timezone', 'Asia/Shanghai', '--engine', 'codex', '--prompt', 'probe'], { port });
  expect(add.code).toBe(0);
  expect(JSON.parse(hits[0].body)).toMatchObject({ type: 'cron', cron, timeZone: 'Asia/Shanghai' });
  for (const zone of ['America/Los_Angeles', 'local']) {
    const edit = await runCli(['task', id, 'edit', '--timezone', zone], { port });
    expect(edit.code).toBe(0);
    expect(JSON.parse(hits.at(-1)!.body)).toEqual({
      id, action: 'update', fields: { timeZone: zone === 'local' ? null : zone },
    });
  }
});

it('displays the cron zone and formats the next run in that zone', async () => {
  const nextFireTime = Date.parse('2027-03-15T08:30Z');
  const timeZone = 'Asia/Shanghai';
  const task = { id: 'task-1-probe', type: 'cron', cron: '30 16 * * 1-5', timeZone, nextFireTime, message: 'probe' };
  const { port } = await startStub(() => ({ body: { tasks: [task] } }));
  const result = await runCli(['task', 'list', '--long'], { port, env: { TZ: 'America/Los_Angeles' } });
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('30 16 * * 1-5 Asia/Shanghai');
  expect(result.stdout).toContain(new Date(nextFireTime).toLocaleString(undefined, { timeZone }));
});
