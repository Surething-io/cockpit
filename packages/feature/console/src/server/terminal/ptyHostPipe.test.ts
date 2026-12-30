/**
 * A one-shot command started the way the Console starts it: the shell
 * commandLaunch picks, spawned by the real host (bin/pty-host.mjs).
 *
 * Runs on every platform. How the host spawns decides whether a shell works at
 * all: detached on Windows, PowerShell exits with code 0 and prints nothing.
 */
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { connect, type Socket } from 'net';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sanitizedSpawnEnv } from '@cockpit/shared-utils';
import { commandLaunch } from '@cockpit/shared-utils/commandShell';

const HOST = join(__dirname, '../../../../../../bin/pty-host.mjs');

let dir: string;
let host: ChildProcess;
let sock: Socket | undefined;
const runs = new Map<string, { out: string; done: (code: number) => void }>();

const run = (id: string, command: string) => new Promise<{ out: string; code: number }>((resolve) => {
  const entry = { out: '', done: (code: number) => resolve({ out: entry.out, code }) };
  runs.set(id, entry);
  sock!.write(JSON.stringify({ op: 'spawn', id, kind: 'pipe', ...commandLaunch(command), cwd: dir, env: sanitizedSpawnEnv() }) + '\n');
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pty-pipe-'));
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${basename(dir)}` : join(dir, 'h.sock');
  host = spawn(process.execPath, [HOST, '--serve', '--socket', socketPath, '--dir', dir], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !sock; i++) {
    await new Promise((r) => setTimeout(r, 50));
    sock = await new Promise<Socket | undefined>((resolve) => {
      const s = connect(socketPath);
      s.once('connect', () => resolve(s));
      s.once('error', () => resolve(undefined));
    });
  }
  let buf = '';
  sock!.setEncoding('utf8').on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      const entry = runs.get(msg.id);
      if (msg.ev === 'data' && entry) entry.out += msg.data;
      if (msg.ev === 'exit') entry?.done(msg.exitCode);
    }
  });
});

afterAll(() => {
  try { sock?.write(JSON.stringify({ op: 'shutdown' }) + '\n'); } catch { /* gone */ }
  sock?.destroy();
  host?.kill();
  rmSync(dir, { recursive: true, force: true });
});

it('returns the output, non-ASCII included, and the exit code', async () => {
  const [text, failed] = await Promise.all([run('text', "echo '中文 ok'"), run('failed', 'node -e "process.exit(3)"')]);
  expect(text).toEqual({ out: expect.stringContaining('中文 ok'), code: 0 });
  expect(failed.code).toBe(3);
}, 30000);
