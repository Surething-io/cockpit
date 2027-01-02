import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { globalStateClients } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { getTerminalHistoryPath } from '@cockpit/shared-utils';
import {
  registerCommand,
  getRunningCommand,
  finalizeCommand,
  killCommand,
  listAllRunning,
  interruptCommand,
} from './RunningCommandRegistry';

const children: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Stand-in for a /ws/global-state client.
const sent: string[] = [];
const client = { readyState: 1, send: (d: string) => { sent.push(d); } };
beforeAll(() => { globalStateClients.add(client); });
afterAll(() => {
  globalStateClients.delete(client);
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* */ } }
});

const pings = () => sent.filter((d) => JSON.parse(d).type === 'running-terminals-changed').length;

function track(projectCwd: string, commandId: string, child: ChildProcess) {
  registerCommand({
    commandId, command: 'sleep 300', cwd: projectCwd, projectCwd, tabId: 'default',
    pid: child.pid!, process: child, timestamp: new Date().toISOString(),
  });
}

describe('listAllRunning', () => {
  it('spans projects, skips tombstoned entries, and pings on every change', async () => {
    const base = path.join(os.tmpdir(), `cockpit-running-${Date.now()}`);
    const a = spawn('sleep', ['300'], { stdio: 'ignore' });
    const b = spawn('sleep', ['300'], { stdio: 'ignore' });
    children.push(a, b);

    const before = pings();
    track(`${base}-a`, 'cmd-run-a', a);
    track(`${base}-b`, 'cmd-run-b', b);
    expect(pings() - before).toBe(2);

    const ids = () => listAllRunning().map((r) => r.commandId);
    expect(ids()).toEqual(expect.arrayContaining(['cmd-run-a', 'cmd-run-b']));
    expect(listAllRunning().find((r) => r.commandId === 'cmd-run-b')?.projectCwd).toBe(`${base}-b`);

    killCommand('cmd-run-b'); // tombstone: gone from the list at once
    expect(ids()).toContain('cmd-run-a');
    expect(ids()).not.toContain('cmd-run-b');

    await finalizeCommand('cmd-run-a', 0, a.pid!);
    expect(ids()).not.toContain('cmd-run-a');
    expect(pings() - before).toBeGreaterThanOrEqual(4); // 2 spawns + kill + exit
  });
});

describe('interruptCommand', () => {
  // stdout is a pipe the grandchild holds too: the command only closes once both are gone.
  it('kills the whole process tree and keeps the bubble as a finished entry', async () => {
    const projectCwd = path.join(os.tmpdir(), `cockpit-interrupt-${Date.now()}`);
    // A process with a child of its own, like a real bubble running `npm run dev`. Node on both
    // levels, not `sh -c 'sleep 300 &'`: Git's shell on Windows starts its own programs through a
    // process that is gone at once, which leaves them outside the tree Windows knows.
    const grandchild = 'console.log("up"); setInterval(() => {}, 1000)';
    const child = spawn(process.execPath, ['-e',
      `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'inherit' })`,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child);
    const grandchildUp = new Promise((resolve) => child.stdout.once('data', resolve));
    track(projectCwd, 'cmd-int', child);
    await grandchildUp;
    const historyPath = getTerminalHistoryPath(projectCwd, 'default');
    await vi.waitFor(async () => expect(await fs.readFile(historyPath, 'utf-8')).toContain('cmd-int'), { timeout: 5_000, interval: 25 });

    expect(interruptCommand('cmd-int')).toBe(true);
    // The registry empties before the JSONL is rewritten, so poll the file for
    // the finalized entry rather than the registry plus a fixed delay.
    let entry: { running?: boolean; exitCode?: number } | undefined;
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await sleep(100)) {
      const content = await fs.readFile(historyPath, 'utf-8').catch(() => '');
      entry = content.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        .find((e) => e.id === 'cmd-int');
      if (entry && !entry.running && entry.exitCode !== undefined) break;
    }
    expect(getRunningCommand('cmd-int')).toBeUndefined();
    expect(entry?.running).toBeFalsy();      // finalized, not left as a placeholder
    expect(entry?.exitCode).toBeDefined();   // persisted: the bubble stays, as finished
  }, 20_000);

  it('refuses unknown and tombstoned commands', () => {
    expect(interruptCommand('cmd-does-not-exist')).toBe(false);
    const c = spawn('sleep', ['300'], { stdio: 'ignore' });
    children.push(c);
    track(path.join(os.tmpdir(), `cockpit-int-dead-${Date.now()}`), 'cmd-int-dead', c);
    killCommand('cmd-int-dead');
    expect(interruptCommand('cmd-int-dead')).toBe(false);
  });
});
