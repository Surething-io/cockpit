#!/usr/bin/env node

/**
 * cockpit secret — ask the user for one value in the chat, print it to stdout.
 *
 *   cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
 *
 * Inside an agent run the request is addressed by $COCKPIT_RUN_ID and the
 * session's chat (desktop and /m) shows an input card for it. From anywhere else
 * — an agent or script outside Cockpit — it is a card on the Cockpit board
 * (desktop and /m) naming the caller (PDR-0004). The call blocks until the user
 * submits or declines; the value is written to stdout with
 * a trailing newline, so `sudo -S` and similar line readers take it directly.
 *
 * Pipe it straight into the command that needs it. Anything that stores or
 * prints the value (`x=$(cockpit secret …)`, `| tee`) puts it in the transcript.
 * The card shows the calling command line so the user can refuse such a call.
 *
 * Exit codes: 0 submitted · 1 declined / expired / run ended · 2 usage · 3 server unreachable
 */
import { execFileSync } from 'child_process';
import { serverPort } from './cockpitHome.mjs';
import { callerName, cockpitFetch, exitCodeForStatus, serverBase } from './cli/client.mjs';
import { domainHelp } from './cli/help.mjs';
import { findDomain } from './cli/registry.mjs';
import { given } from './cli/flags.mjs';

// `cockpit secret ask "<prompt>"` and `cockpit secret "<prompt>"` are the same
// (the registry's `bareVerb`).
const { words, flags } = given('secret');
if (words[0] === findDomain('secret').bareVerb) words.shift();

if (!words.length || flags.help) {
  process.stdout.write(`${domainHelp('secret')}\n`);
  process.exit(flags.help ? 0 : 2);
}

const prompt = words.join(' ').trim();
// Outside a run, say where the question went: nothing else on this terminal
// shows that the command is waiting for someone.
if (!process.env.COCKPIT_RUN_ID) {
  process.stderr.write(`cockpit secret: asked on the Cockpit board as "${callerName()}" (${serverBase()}) — waiting for an answer…\n`);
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

// The client's transport is node:http, so this request may wait as long as the
// user takes (undici's fetch would give up after 300 s of silence).
const body = JSON.stringify({ prompt, command: callerCommand() });
let result;
try {
  const res = await cockpitFetch('/api/secret/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  let data = null;
  try { data = await res.json(); } catch { /* reported below */ }
  result = { status: res.status, data };
} catch (error) {
  result = { error: error.cause ?? error };
}

if (result.error) {
  process.stderr.write(`cockpit secret: Cockpit server not reachable on port ${serverPort()} (${result.error.code ?? result.error.message}).\n`);
  process.exit(3);
}
if (result.status !== 200 || !result.data) {
  process.stderr.write(`cockpit secret: ${result.data?.error ?? `HTTP ${result.status}`}\n`);
  process.exit(result.status === 200 ? 2 : exitCodeForStatus(result.status));
}
if (typeof result.data.value !== 'string') {
  process.stderr.write(`cockpit secret: no value (${result.data.outcome ?? 'declined'}).\n`);
  process.exit(1);
}
process.stdout.write(`${result.data.value}\n`);
