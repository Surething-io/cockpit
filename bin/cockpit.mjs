#!/usr/bin/env node
/**
 * `cockpit` — the CLI entry point.
 *
 * Global flag parsing, then routing. What the commands are lives in
 * ./cli/registry.mjs (ADR-0005): domains are routed to their module from it,
 * and `--help`, `--help --json` and `guide --full` are rendered from it
 * (./cli/help.mjs). `cockpit-dev` re-imports this file with the dev
 * environment pre-set.
 *
 * `__dirname` must stay `bin/` — PROJECT_ROOT and every `./cockpit-*` import
 * resolve from here.
 */

import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { missingAgentBinaries } from '../scripts/agentBinaries.mjs';
import { heapArgs } from './heapLimit.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

// --on <computer>: run the command there (PDR-0016). Read first, so that it may stand
// before the command as well as after it.
const onInline = process.argv.findIndex((a) => a.startsWith('--on='));
if (onInline !== -1) process.argv.splice(onInline, 1, '--on', process.argv[onInline].slice(5));
const onIdx = process.argv.indexOf('--on');
let on = null;
if (onIdx !== -1) {
  on = process.argv[onIdx + 1];
  if (!on || on.startsWith('-')) {
    console.error('cockpit: --on needs the name of a computer (cockpit machine list); nothing was run');
    process.exit(2);
  }
  process.argv.splice(onIdx, 2);
}

// --help / -h (`--json` for the machine-readable form)
if (process.argv[2] === '--help' || process.argv[2] === '-h' || process.argv[2] === 'help') {
  const { readFileSync } = await import('fs');
  const pkg = JSON.parse(readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf8'));
  const help = await import('./cli/help.mjs');
  console.log(process.argv.includes('--json') ? JSON.stringify(help.helpJson(pkg.version)) : help.helpText(pkg.version));
  process.exit(0);
}

// --version / -v
if (process.argv[2] === '--version' || process.argv[2] === '-v') {
  const { readFileSync } = await import('fs');
  const pkg = JSON.parse(readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf8'));
  console.log(pkg.version);
  process.exit(0);
}

// --no-open
const noOpenIdx = process.argv.indexOf('--no-open');
if (noOpenIdx !== -1) {
  process.env.COCKPIT_NO_OPEN = '1';
  process.argv.splice(noOpenIdx, 1);
}

// Parse --port argument
const portIdx = process.argv.indexOf('--port');
if (portIdx !== -1 && process.argv[portIdx + 1]) {
  process.env.PORT = process.argv[portIdx + 1];
  process.argv.splice(portIdx, 2);
}

// Parse --token argument → enable shared-token auth (server.mjs reads
// COCKPIT_TOKEN). Off entirely when omitted. Local (loopback) access stays
// exempt; remote access must present the token.
const tokenIdx = process.argv.indexOf('--token');
if (tokenIdx !== -1 && process.argv[tokenIdx + 1] && !process.argv[tokenIdx + 1].startsWith('-')) {
  process.env.COCKPIT_TOKEN = process.argv[tokenIdx + 1];
  process.argv.splice(tokenIdx, 2);
}

// --as <name>: who is calling, shown on the board. Carried as COCKPIT_CALLER so
// the flag outranks an inherited value and reaches bin/cli/client.mjs.
const asInline = process.argv.findIndex((a) => a.startsWith('--as='));
if (asInline !== -1) process.argv.splice(asInline, 1, '--as', process.argv[asInline].slice(5));
const asIdx = process.argv.indexOf('--as');
if (asIdx !== -1 && process.argv[asIdx + 1] && !process.argv[asIdx + 1].startsWith('-')) {
  process.env.COCKPIT_CALLER = process.argv[asIdx + 1];
  process.argv.splice(asIdx, 2);
}

// --confirm: the user approves this very command before it runs (below).
const confirmIdx = process.argv.indexOf('--confirm');
if (confirmIdx !== -1) process.argv.splice(confirmIdx, 1);

// Subcommand routing

// Flush stdout/stderr before exit. process.exit() does NOT wait for
// async pipe writes to drain — for large outputs (> 16 KiB Node stream
// highWaterMark) this truncates at exactly 16384 bytes on macOS pipes.
// Without this, an ollama agent capturing our stdout via execAsync
// receives a cleanly cut mid-string blob and then misdiagnoses it as
// "output truncated" (reproduced in sessions 6910d071 & 22727dd4).
async function flushAndExit(code) {
  const drain = (stream) => new Promise((resolve) => {
    if (!stream.writableLength) { resolve(); return; }
    // Writing an empty string returns false iff the stream is backpressured;
    // the callback then fires once the kernel has actually accepted the data.
    stream.write('', 'utf8', () => resolve());
  });
  try { await Promise.all([drain(process.stdout), drain(process.stderr)]); } catch { /* ignore */ }
  process.exit(code);
}

const registry = await import('./cli/registry.mjs');

// A domain → its module, with argv shifted so the module sees its own args.
// Modules either export `done` (a promise of their run) or do their work in
// top-level await and exit on their own error paths.
const domain = registry.findDomain(process.argv[2]);
if (domain) {
  process.argv.splice(2, 1);
  // --json envelope and board link, for every module at once (bin/cli/output.mjs).
  const args = process.argv.slice(2);
  const { shapeOutput } = await import('./cli/output.mjs');
  const { readCommand, refusal } = await import('./cli/flags.mjs');
  const command = readCommand(domain, args);
  const { verb, words } = command;
  // `--help` asks how a command works: answered here, from the registry and
  // bin/cli/help/<domain>.mjs, before any module can act. A verb gets its own
  // help (also `cockpit browser click --help`, with no id); anything else, and
  // a bare `cockpit <domain>`, gets the domain's verb list (unless it `runsBare`).
  const wantsHelp = args.includes('--help') || args.includes('-h');
  if (wantsHelp || (args.length === 0 && !domain.runsBare)) {
    const help = await import('./cli/help.mjs');
    // Help ignores the id's shape: `session <id> wait --help` explains wait
    // whatever stands in for the id.
    const named = (words.length ? verb?.verb : undefined)
      ?? domain.instance.find((x) => x.verb === words[1])?.verb
      ?? [...domain.collection, ...domain.instance].find((x) => x.verb === words[0])?.verb;
    const id = !domain.collection.some((x) => x.verb === words[0]) && words.length >= 2 ? words[0] : undefined;
    process.stdout.write(`${named ? help.verbHelp(domain.name, named, { id }) : help.domainHelp(domain.name, { id })}\n`);
    await flushAndExit(0);
  }
  // Before anything runs or the user is asked: every flag is one this verb reads, with its value.
  if (command.problem) {
    process.stderr.write(refusal(domain, command));
    await flushAndExit(2);
  }
  if (on && !domain.remote) {
    const able = registry.DOMAINS.filter((d) => d.remote).map((d) => d.name).join(' and ');
    process.stderr.write(`cockpit ${domain.name}: --on works with ${able} only; nothing was run\n`);
    await flushAndExit(2);
  }
  shapeOutput({ json: ('json' in command.flags), writes: registry.recorded(verb) });
  // A list that stops short names the command for the rest (bin/cli/list.mjs).
  (await import('./cli/list.mjs')).setListDomain(domain.name);
  if (confirmIdx !== -1) {
    if (!verb) {
      process.stderr.write(`cockpit --confirm: not a ${domain.name} command to confirm — see cockpit ${domain.name} --help\n`);
      await flushAndExit(2);
    }
    // Before setWriteCommand: asking changes nothing, so it is not on the ledger.
    const { confirmCommand } = await import('./cli/ask.mjs');
    const { failWith, logicalCwd } = await import('./cli/client.mjs');
    const answer = await confirmCommand({
      argv: [...(on ? ['--on', on] : []), domain.name, ...command.args], summary: verb.summary, tier: registry.tierOf(verb), cwd: logicalCwd(),
    }).catch((err) => failWith('cockpit --confirm', err));
    if (!answer.ok) {
      process.stderr.write(`cockpit --confirm: not approved (${answer.outcome}); nothing was run.\n`);
      if (('json' in command.flags)) process.stdout.write(JSON.stringify({ approved: false, outcome: answer.outcome }));
      await flushAndExit(1);
    }
  }
  // A recorded write goes on the activity ledger under its registry name; a
  // page action (a click, a script) changes nothing Cockpit keeps.
  if (registry.recorded(verb)) (await import('./cli/client.mjs')).setWriteCommand(`${domain.name} ${verb.verb}${on ? ` (on ${on})` : ''}`);
  // After --confirm, which asks here.
  if (on) (await import('./cli/client.mjs')).setOn(on);
  const mod = await import(domain.handler);
  if (mod.done) await mod.done;
  await flushAndExit(process.exitCode ?? 0);
}

if (on) {
  // Said, not ignored: it would act on this computer instead.
  console.error('cockpit --on: only for overview and session commands; nothing was run.');
  process.exit(2);
}

if (confirmIdx !== -1) {
  // Said, not ignored: whoever wrote it expects to be asked.
  console.error('cockpit --confirm: only for domain commands (cockpit <domain> <verb> …); nothing was run.');
  process.exit(2);
}

if (process.argv[2] === 'guide' && (process.argv.includes('--install') || process.argv.includes('--uninstall'))) {
  // A pointer to `guide` in an outside agent's instruction file — see guideInstall.mjs.
  const { runGuideInstall } = await import('./cli/guideInstall.mjs');
  const cli = process.env.COCKPIT_ENV === 'dev' ? 'cockpit-dev' : 'cockpit';
  await flushAndExit(runGuideInstall(process.argv.slice(3), { cli }));
}

if (process.argv[2] === 'guide') {
  // The manual, the same text as the /cc skill; --full: every verb — see cli/manual.mjs.
  const unknown = process.argv.slice(3).find((a) => !['--full', '--help', '-h'].includes(a));
  if (unknown) {
    process.stderr.write(`cockpit guide: unknown option ${unknown}\n`);
    await flushAndExit(2);
  }
  const { readFileSync } = await import('fs');
  const { version } = JSON.parse(readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf8'));
  if (process.argv.includes('--full')) {
    process.stdout.write((await import('./cli/help.mjs')).referenceText(version));
  } else {
    const { guideText } = await import('./cli/manual.mjs');
    const { cliName } = await import('./cli/list.mjs');
    const { shellWord } = await import('../packages/shared/utils/src/shellWord.mjs');
    const source = readFileSync(resolve(PROJECT_ROOT, 'skills/cc/SKILL.md'), 'utf8');
    process.stdout.write(guideText(source, { version, cli: shellWord(cliName()) }));
  }
  await flushAndExit(0);
}

if (process.argv[2] === 'app') {
  // Desktop app matching this package's version — see cock-app.mjs.
  const { runApp } = await import('./cock-app.mjs');
  const code = await runApp(process.argv.slice(3));
  await flushAndExit(code);
}

if (process.argv[2] === 'doctor') {
  // Local checks, no server needed — see cock-doctor.mjs.
  const { runDoctor } = await import('./cock-doctor.mjs');
  await flushAndExit(await runDoctor(process.argv.slice(3)));
}

if (process.argv[2] === 'update') {
  // Two mechanisms, picked by whether a server is live — see cock-service.mjs.
  const svc = await import('./cock-service.mjs');
  const code = await svc.update();
  await flushAndExit(code);
}

// ============================================
// Resolve project directory (if provided)
// ============================================
const { existsSync, mkdirSync, statSync } = await import('fs');
const { homedir } = await import('os');

// Background process management. Must be routed BEFORE the project-directory
// fallback below, which treats any unrecognised first argument as a path and
// creates it — `cockpit start` would otherwise mkdir ./start.
const SERVICE_COMMANDS = new Set(['start', 'stop', 'restart', 'status']);
if (SERVICE_COMMANDS.has(process.argv[2])) {
  const sub = process.argv[2];
  const svc = await import('./cock-service.mjs');
  // `restart --force` acknowledges dropping a token gate (see cock-service.mjs).
  const forceIdx = process.argv.indexOf('--force');
  const svcForce = forceIdx !== -1;
  if (svcForce) process.argv.splice(forceIdx, 1);
  // None of these take a project path — the background server is not tied to a
  // project. Say so rather than silently ignoring the argument, since
  // `cockpit <path>` (foreground) does accept one and the difference is easy
  // to trip over.
  const stray = process.argv[3];
  if (stray && !stray.startsWith('-')) {
    console.error(`cockpit ${sub}: ignoring '${stray}' — the background server is not bound to a project.`);
    console.error(`  Open a project from the UI, or run \`cockpit ${stray}\` to start in the foreground.\n`);
  }
  const code = await svc[sub]({ force: svcForce });
  await flushAndExit(code);
}

const knownCommands = registry.commandNames();
const arg = process.argv[2];
let projectDir = null;

// First arg is neither a flag nor a command. It opens a project only when it
// reads as a path — a `/` or `\`, a leading `.` or `~`, a drive letter, or an
// existing directory. Any other word is an unknown command: exit 2 with no side
// effect. (It used to be created as a directory and a server started — which is
// where every typo and every skill-vs-older-CLI mismatch ended up;
// constraints/cli-unknown-word-is-an-error.test.ts.)
const readsAsPath = (a) => /[\\/:]/.test(a) || a.startsWith('.') || a.startsWith('~')
  || (existsSync(resolve(a)) && statSync(resolve(a)).isDirectory());
if (arg && !arg.startsWith('-') && !knownCommands.has(arg)) {
  if (!readsAsPath(arg)) {
    console.error(`cockpit: unknown command "${arg}".`);
    console.error(`  Commands: ${[...knownCommands].sort().join(', ')} — see cockpit --help`);
    console.error(`  To open a new directory with that name: cockpit ./${arg}`);
    process.exit(2);
  }
  // Expand ~ to the home directory
  const raw = arg.startsWith('~') ? arg.replace(/^~/, homedir()) : arg;
  projectDir = resolve(raw);
  // Create the directory if it doesn't exist
  if (!existsSync(projectDir)) {
    mkdirSync(projectDir, { recursive: true });
    console.log(`Created ${projectDir}`);
  }
}

// Default prod port — for starting the server only. Set here, after the
// subcommand routing above, so `cockpit browser` & co. still find an
// instance isolated with COCKPIT_HOME through its server.json
// (bin/cockpitHome.mjs serverPort) instead of being pinned to 3457.
if (!process.env.COCKPIT_PORT) {
  process.env.COCKPIT_PORT = '3457';
}

// ============================================
// Check if server is already running
// ============================================
const { launchPort, serverEnv } = await import('./cockpitHome.mjs');
const port = launchPort();

async function isServerRunning() {
  try {
    const res = await fetch(`http://localhost:${port}/api/version`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

const { exec } = await import('child_process');
const running = await isServerRunning();

if (running) {
  // Server already running → open the browser and exit immediately
  const base = `http://localhost:${port}`;
  const url = projectDir ? `${base}/?cwd=${encodeURIComponent(projectDir)}` : base;
  if (!process.env.COCKPIT_NO_OPEN) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    exec(`${cmd} ${url}`);
  }
  console.log(`Cockpit is already running → ${url}`);
  process.exit(0);
}

// ============================================
// Start server (foreground, Ctrl+C to stop)
// ============================================
const isDev = process.env.COCKPIT_ENV === 'dev';
if (!isDev && !existsSync(resolve(PROJECT_ROOT, '.next-prod', 'BUILD_ID'))) {
  console.error('No production build found.\n');
  console.error('Run: npm run build');
  process.exit(1);
}

// Warn (don't block) if an agent's native binary is missing — every other panel
// still works, but that engine would otherwise fail only once the user sends a
// message, and Codex would not even fail loudly: it silently falls back to an
// unpinned `codex` on PATH. See scripts/agentBinaries.mjs.
const missingBinaries = missingAgentBinaries();
if (missingBinaries.length) {
  console.error(`Warning: the native ${missingBinaries.join(' and ')} CLI binary is missing; ${missingBinaries.length > 1 ? 'those engines' : 'that engine'} may not work.`);
  console.error('Fix: npm uninstall -g @surething/cockpit && npm install -g @surething/cockpit\n');
}

// Hand the project directory to server.mjs so it opens the right URL
if (projectDir) {
  process.env.COCKPIT_OPEN_PROJECT = projectDir;
}

console.log('Starting Cockpit...');
const args = [...heapArgs(), ...(isDev ? ['--import', 'tsx', 'server.mjs'] : ['server.mjs'])];
// Pass a crash on, or a service manager takes it for a clean stop and never restarts.
const { status } = spawnSync('node', args, { cwd: PROJECT_ROOT, stdio: 'inherit', env: serverEnv() });
process.exitCode = status ?? 1;
