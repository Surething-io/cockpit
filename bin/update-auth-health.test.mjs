import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { authenticatedUpdateHealth, supportsAccessHandoff } from './update-control.mjs';

it('requires the replacement to reject anonymous remote requests and accept its expected credential', async () => {
  const healthy = { app: 'cockpit', pid: 42 };
  const probe = vi.fn().mockResolvedValueOnce({ status: 401 }).mockResolvedValueOnce({ status: 200, health: healthy });
  expect(await authenticatedUpdateHealth(probe, 'test-token', { Host: 'cockpit.test' })).toEqual(healthy);
  expect(probe.mock.calls.map(([headers]) => headers)).toEqual([
    { Host: 'cockpit.test', 'X-Forwarded-For': '203.0.113.1' },
    { Host: 'cockpit.test', 'X-Forwarded-For': '203.0.113.1', Authorization: 'Bearer test-token' },
  ]);

  const anonymous = vi.fn().mockResolvedValue({ status: 200, health: healthy });
  expect(await authenticatedUpdateHealth(anonymous, 'test-token')).toBeNull();
  expect(anonymous).toHaveBeenCalledTimes(1);
});

it('recognizes a boot snapshot only on packages declaring the handoff protocol', () => {
  expect(supportsAccessHandoff({ version: '1.1.11' })).toBe(false);
  expect(supportsAccessHandoff({ cockpitAccessHandoff: 1 })).toBe(true);
  expect(supportsAccessHandoff({ cockpitAccessHandoff: 2 })).toBe(false);
});

it('refuses to launch an old package without the required saved-token handoff', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'cockpit-update-auth-'));
  const root = join(scratch, 'release');
  const home = join(scratch, 'store');
  const marker = join(root, 'started.txt');
  const version = '1.0.0';
  try {
    await mkdir(root);
    await writeFile(join(root, 'package.json'), JSON.stringify({ version }));
    await writeFile(join(root, 'server.mjs'),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "started");`);
    const updater = fileURLToPath(new URL('./updater.mjs', import.meta.url));
    await expect(promisify(execFile)(process.execPath, [
      updater, '--root', root, '--home', home, '--from', version, '--restart-only', '--update-id', 'test-handoff',
    ], {
      env: { ...process.env, COCKPIT_TOKEN: '', COCKPIT_HANDOFF_TOKEN: 'test-saved-token' },
    })).rejects.toMatchObject({ code: 1 });
    await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    const state = JSON.parse(await readFile(join(home, 'update-jobs', 'test-handoff.json'), 'utf8'));
    expect(state).toMatchObject({ phase: 'failed', restarted: false });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
