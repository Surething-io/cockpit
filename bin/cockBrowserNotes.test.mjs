// `cockpit browser` prints the server's `notes` (e.g. "this tab is in the
// background") to stderr, and nothing but the command's data to stdout — so a
// caller parsing `evaluate` output never sees a note mixed into its value.
import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'child_process';
import { createServer } from 'http';
import { join } from 'path';

const CLI = join(__dirname, 'cock-browser.mjs');
const servers = [];
afterEach(() => { while (servers.length) servers.pop().close(); });

async function serve(body) {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    });
  });
  servers.push(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return server.address().port;
}

function run(port, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, COCKPIT_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('exit', code => resolve({ code, stdout, stderr }));
  });
}

describe('cockpit browser — notes', () => {
  it('prints notes to stderr and only the data to stdout', async () => {
    const port = await serve({ ok: true, data: { n: 42 }, notes: ['This tab is in the background.'] });
    const r = await run(port, ['abcd', 'evaluate', '1']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ n: 42 });
    expect(r.stderr).toContain('This tab is in the background.');
  }, 15_000);

  it('prints the notes beside the error when the command fails', async () => {
    const port = await serve({ ok: false, error: 'wait timed out', notes: ['This tab is in the background.'] });
    const r = await run(port, ['abcd', 'wait', '--selector', '.x']);
    expect(r.code).not.toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('wait timed out');
    expect(r.stderr).toContain('This tab is in the background.');
  }, 15_000);

  it('prints nothing extra when there are no notes', async () => {
    const port = await serve({ ok: true, data: { n: 42 } });
    const r = await run(port, ['abcd', 'evaluate', '1']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ n: 42 });
    expect(r.stderr).toBe('');
  }, 15_000);
});
