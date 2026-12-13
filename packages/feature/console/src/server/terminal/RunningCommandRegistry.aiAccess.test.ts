/**
 * AI access to a terminal is a grant, not a side effect of starting it.
 *
 * TerminalBridge is what `cockpit terminal <id> …` resolves against, so being
 * registered there IS being operable by an agent. The badge's grey dot promises
 * "not connected"; that promise only holds if a user-started terminal stays out
 * of the bridge until the user clicks it. An agent-started one
 * (`aiAuthorized`) is in from birth, and the running list reports which is which
 * so the badge can show it.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import os from 'os';
import path from 'path';
import { registerCommand, killCommand, listAllRunning, getRunningCommands } from './RunningCommandRegistry';
import { getTerminalShortId, registerTerminal } from './TerminalBridge';

const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* */ } }
});

function start(projectCwd: string, commandId: string, aiAuthorized?: boolean) {
  const child = spawn('sleep', ['300'], { stdio: 'ignore' });
  children.push(child);
  registerCommand({
    commandId, command: 'sleep 300', cwd: projectCwd, projectCwd, tabId: 'default',
    pid: child.pid!, process: child, timestamp: new Date().toISOString(),
    ...(aiAuthorized ? { aiAuthorized: true } : {}),
  });
}

const reported = (projectCwd: string, id: string) => ({
  all: listAllRunning().find((r) => r.commandId === id)?.aiAuthorized ?? false,
  project: getRunningCommands(projectCwd).find((r) => r.commandId === id)?.aiAuthorized ?? false,
});

describe('terminal AI access', () => {
  const cwd = path.join(os.tmpdir(), `cockpit-ai-access-${Date.now()}`);

  it('a user-started terminal is not operable until the user connects it', () => {
    start(cwd, 'cmd-user-1');
    expect(getTerminalShortId('cmd-user-1')).toBeUndefined();
    expect(reported(cwd, 'cmd-user-1')).toEqual({ all: false, project: false });

    registerTerminal('default', 'cmd-user-1', 'sleep 300', cwd); // the badge click
    expect(getTerminalShortId('cmd-user-1')).toBeDefined();
    expect(reported(cwd, 'cmd-user-1')).toEqual({ all: true, project: true });
    killCommand('cmd-user-1');
  });

  it('an agent-started terminal is operable from birth', () => {
    start(cwd, 'cmd-agent-1', true);
    expect(getTerminalShortId('cmd-agent-1')).toBeDefined();
    expect(reported(cwd, 'cmd-agent-1')).toEqual({ all: true, project: true });
    killCommand('cmd-agent-1');
  });
});
