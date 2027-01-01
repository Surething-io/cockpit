import { EventEmitter } from 'events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { spawn, execFileSync } = vi.hoisted(() => ({ spawn: vi.fn(), execFileSync: vi.fn() }));
vi.mock('child_process', async (original) => ({ ...(await original<typeof import('child_process')>()), spawn, execFileSync }));
vi.mock('@cockpit/shared-utils', () => ({ isWindows: true }));
import { interruptPidTree } from './processTree';

let killer: EventEmitter;
let kill: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  killer = new EventEmitter();
  spawn.mockReset().mockReturnValue(killer);
  kill = vi.spyOn(process, 'kill').mockReturnValue(true);
});
afterEach(() => { kill.mockRestore(); });

it('ends the whole tree with taskkill, without waiting for it', () => {
  interruptPidTree(4321);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/taskkill\.exe$/), ['/PID', '4321', '/T', '/F'], expect.objectContaining({ windowsHide: true }),
  );
  killer.emit('exit', 0);
  expect(kill).not.toHaveBeenCalled();
  expect(execFileSync).not.toHaveBeenCalled();
});

it.each([['cannot start', 'error', new Error('ENOENT')], ['fails', 'exit', 1]] as const)('still ends the command itself when taskkill %s', (_, event, value) => {
  interruptPidTree(4321);
  killer.emit(event, value);
  expect(kill).toHaveBeenCalledWith(4321);
});
