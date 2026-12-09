#!/usr/bin/env node

/**
 * cockpit secret — ask the user for one value in the chat, print it to stdout.
 *
 *   cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
 *
 * Only works inside an agent run: the request is addressed by $COCKPIT_RUN_ID,
 * and the session's chat (desktop and /m) shows an input card for it. The call
 * blocks until the user submits or declines; the value is written to stdout with
 * a trailing newline, so `sudo -S` and similar line readers take it directly.
 *
 * Pipe it straight into the command that needs it. Anything that stores or
 * prints the value (`x=$(cockpit secret …)`, `| tee`) puts it in the transcript.
 * The card shows the calling command line so the user can refuse such a call.
 *
 * Exit codes: 0 submitted · 1 declined / expired / run ended · 2 usage · 3 server unreachable
 */
import { request } from 'http';
import { execFileSync } from 'child_process';
import { serverPort } from './cockpitHome.mjs';

const args = process.argv.slice(2);

const HELP = `Usage: cockpit secret "<what to ask for>"

Ask the user for a value (password, one-time code, token) through the chat of the
session this agent runs in, then print it to stdout. Blocks until answered.

Pipe the output straight into the consumer, never into a variable or a file:
  cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
  cockpit secret "sudo password" | sudo -S -p "" launchctl kickstart system/com.example

The user sees the prompt and the full calling command line, and can decline.

Exit: 0=submitted, 1=declined/expired/run ended, 2=usage, 3=server unreachable
`;

if (!args.length || args[0] === '--help' || args[0] === '-h') {
  process.stdout.write(HELP);
  process.exit(args.length ? 0 : 2);
}

const prompt = args.join(' ').trim();
const runId = process.env.COCKPIT_RUN_ID;
if (!runId) {
  process.stderr.write('cockpit secret: COCKPIT_RUN_ID is not set; it only works inside a Cockpit agent run.\n');
  process.exit(2);
}

/**
 * The shell command line this was started from, shown on the card. Best effort.
 *
 * `-ww` matters: with output going to a pipe, Linux procps cuts the column to 80
 * characters, and the cut-off tail (`| tee …`, a redirect) is exactly what the user
 * needs to see before handing over a value.
 */
function callerCommand() {
  if (process.platform === 'win32') return undefined;
  try {
    return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(process.ppid)], { encoding: 'utf8', timeout: 2000 }).trim() || undefined;
  } catch {
    return undefined;
  }
}

// node:http rather than fetch: undici gives up on a response after 300 s of
// silence, and this request legitimately waits for as long as the user takes.
const body = JSON.stringify({ prompt, command: callerCommand() });
const result = await new Promise((resolveResult) => {
  const req = request({
    host: 'localhost', port: serverPort(), path: '/api/secret/request', method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-cockpit-run-id': runId },
  }, (res) => {
    let raw = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { raw += chunk; });
    res.on('end', () => {
      let data = null;
      try { data = JSON.parse(raw); } catch { /* reported below */ }
      resolveResult({ status: res.statusCode ?? 0, data });
    });
  });
  req.on('error', (error) => resolveResult({ error }));
  req.end(body);
});

if (result.error) {
  process.stderr.write(`cockpit secret: Cockpit server not reachable on port ${serverPort()} (${result.error.code ?? result.error.message}).\n`);
  process.exit(3);
}
if (result.status !== 200 || !result.data) {
  process.stderr.write(`cockpit secret: ${result.data?.error ?? `HTTP ${result.status}`}\n`);
  process.exit(2);
}
if (typeof result.data.value !== 'string') {
  process.stderr.write(`cockpit secret: no value (${result.data.outcome ?? 'declined'}).\n`);
  process.exit(1);
}
process.stdout.write(`${result.data.value}\n`);
