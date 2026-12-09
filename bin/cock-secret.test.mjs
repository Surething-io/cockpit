import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'child_process';
import { createServer } from 'http';
import { join } from 'path';
import { promisify } from 'util';

const run = promisify(execFile);
const bin = join(process.cwd(), 'bin', 'cock-secret.mjs');
let server;
let port;
const received = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      received.push({ runId: req.headers['x-cockpit-run-id'], body: JSON.parse(raw) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ value: 'v4lue', outcome: 'submitted' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

describe.skipIf(process.platform === 'win32')('cockpit secret', () => {
  it('reports the whole calling command line, past the 80 columns ps uses for a pipe', async () => {
    // The tail is what matters: it names where the value goes.
    const tail = '| cat # where-the-value-goes-' + 'x'.repeat(80);
    const script = `node '${bin}' 'a prompt' ${tail}`;
    const { stdout } = await run('/bin/sh', ['-c', script], {
      env: { ...process.env, COCKPIT_RUN_ID: 'run-1', COCKPIT_PORT: String(port), COLUMNS: '80' },
    });
    expect(stdout).toBe('v4lue\n');
    const request = received.at(-1);
    expect(request.runId).toBe('run-1');
    expect(request.body.prompt).toBe('a prompt');
    expect(request.body.command.length).toBeGreaterThan(80);
    expect(request.body.command).toContain(tail);
  });
});
