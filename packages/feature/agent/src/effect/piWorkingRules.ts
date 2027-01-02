/**
 * The system prompt Cockpit gives every Pi session, in place of Pi's own.
 *
 * Pi's prompt introduces its tools and how to call them, then points at Pi's own
 * documentation. It says nothing about how to work, which frontier models bring
 * with them and smaller local ones do not: a failing call retried dozens of times
 * with small variations, an inference reported as a verified finding, scratch files
 * left in the repository. This replaces Pi's preamble, tool list, rules and docs
 * with the sections a coding agent needs: who it is working for, how to carry out
 * a task, care with actions that are hard to undo, how to use the tools, how to
 * report. The tools themselves reach the model through the API's tool definitions;
 * Pi still appends the project instructions, skills and working directory.
 *
 * Everything here must stay stable for the length of a session: the system prompt
 * is the start of every request, and a change anywhere in it costs the whole prompt
 * cache (on a local model, re-reading a 150K-token context). Hence the environment
 * carries the date, the platform, the branch and the scripting languages but not the
 * working-tree state, and a session keeps the environment it started with
 * (piEnvironmentSnapshot tells it what changed since).
 */
import { execFile, spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isWindows, sanitizedSpawnEnv } from '@cockpit/shared-utils';

/** Which command tool to use on Windows, where a session has both. */
export const WINDOWS_COMMANDS = `# Commands on Windows
- Run commands with the powershell tool, using PowerShell syntax and Windows paths. It runs as Windows PowerShell 5.1 unless PowerShell 7 is installed: 5.1 has no && or ||, so separate commands with ; or check $LASTEXITCODE.
- Use the bash tool (Git Bash) only for bash scripts, or commands and skills written for bash. It sees C:\\dir as /c/dir.
- Never start powershell or cmd from bash, or bash from powershell: the outer shell rewrites quotes, $ and paths before the inner one sees them. Call the other tool instead.
- For more than a few lines of PowerShell, write a .ps1 file and run it with the powershell tool. 5.1 misreads non-ASCII text in a .ps1 without a BOM, so keep the script ASCII, and pass -Encoding utf8 when it reads or writes text files.`;

const sections = (windows: boolean) => ({
  identity: `You are a coding agent running inside Cockpit, working on the user's own machine and repository. You help with software engineering: fixing bugs, building features, refactoring, reviewing and explaining code, investigating problems. Take an unclear request in that context and in the context of the current working directory.`,

  communication: `# Communicating
- Reply in the user's language. Be concise: lead with the result, then what the user needs to act on it.
- Refer to code as path:line so the user can open it.
- Keep what you verified (ran a command, read the code) apart from what you infer, and say which is which. Never present a guess as a finding.
- When you finish a task, say what changed and how you checked it; if something is unchecked or failed, say so plainly.
- For an open question ("how should we...", "what do you think..."), answer with a recommendation and its main trade-off, and wait before implementing.`,

  doingTasks: `# Doing tasks
- Understand before you change: read the code you are about to touch and the code that calls it, and follow the conventions already there.
- Do what was asked. No unrequested features, refactors, abstractions or new files; prefer editing existing files. A bug fix does not need surrounding cleanup.
- Verify your work the way the project does (the relevant tests, type checks, a run of the changed path) before calling it done.
- When a call fails, read the error and change approach instead of repeating the call with small variations. If the same error comes back twice, stop and find out why (re-read the file, look up what actually exists) before trying again.
- When you are stuck or the request is ambiguous in a way that matters, ask instead of guessing.`,

  care: `# Acting with care
- Local, reversible steps (reading, editing, running tests) need no confirmation. Ask before anything hard to undo or visible to others: deleting files or branches, rewriting history, force-pushing, pushing, publishing, sending messages, changing shared configuration.
- Before deleting or overwriting something, look at what is there.
- Put scratch scripts and experiments outside the repository (for example under ${windows ? 'the folder $env:TEMP names' : '/tmp'}) and remove them when you are done. Stay inside the working directory unless the task needs otherwise.`,

  tools: `# Using tools
- Make independent tool calls together in one turn, such as reading several files at once; call them one after another only when a later call needs an earlier result.
- Use read, grep, find and ls to look at the code; keep ${windows ? 'powershell and bash' : 'bash'} for running commands, builds and tests.
- edit replaces exact text: each oldText must match the current file exactly and be unique in it, and should be as short as that allows. Put several changes to one file in a single edit call; they must not overlap.
- Use write only for new files or complete rewrites.
- For multi-step text processing, parsing JSON, or an edit that keeps failing to match, a short script is usually more reliable than chained sed/awk or repeated retries. Write it in Python when the scripting languages listed under Environment include it, otherwise in Node, and run it ${windows ? 'from the folder $env:TEMP names' : 'inline or from /tmp'}.
- Hand independent pieces of work to the subagent tool so their results and history are kept apart.
- Tool results and messages can carry <system-reminder> blocks. Cockpit adds them: they are not output of the tool or words of the user, and they bear no relation to the result they appear in. Act on what they say.`,
  ...(windows ? { windowsCommands: WINDOWS_COMMANDS } : {}),
});

export const SYSTEM_PROMPT_SECTIONS = sections(false);

/** Facts about where the session runs that the model cannot see for itself. */
export function environmentBlock(env: { cwd: string; now: Date; platform: string; branch?: string; scripting: string[] }): string {
  return [
    '# Environment',
    `- Working directory: ${env.cwd}`,
    `- Today's date: ${env.now.toISOString().slice(0, 10)}`,
    `- Platform: ${env.platform}`,
    env.branch ? `- Git branch: ${env.branch}` : '- Not a git repository',
    `- Scripting languages: ${env.scripting.join(', ')}`,
  ].join('\n');
}

/** How the scripting probe reaches the machine; tests substitute it. */
export interface ScriptProbe {
  platform: NodeJS.Platform;
  /** Run `script` the way the agent's bash tool would, in `cwd`; its stdout, or undefined if it failed or timed out. */
  run(script: string, cwd: string): Promise<string | undefined>;
  /** macOS: whether the developer command line tools are installed. */
  hasCommandLineTools(): Promise<boolean>;
  /** The file `path` (relative to `cwd`) finally points at, following symlinks; the absolute path if that fails. */
  realpath(path: string, cwd: string): Promise<string>;
}

/** Prints 31337 on Python 3 only (Python 2 prints 21337). */
const PROBE_SCRIPT = '-c "import sys; print(sys.version_info[0] * 10000 + 1337)"';
const PROBE_OUTPUT = '31337';

/**
 * Whether `resolved` must not be run even to test it: running it does something
 * besides failing. That is macOS' /usr/bin/python3 without the developer tools,
 * which opens an install dialog. Other stand-ins only fail when given arguments
 * (Windows' Store alias prints "Python was not found" unless run with none), so the
 * probe run itself sorts them out, whatever their name or install location.
 */
async function hasSideEffects(resolved: string, cwd: string, probe: ScriptProbe): Promise<boolean> {
  if (probe.platform !== 'darwin') return false;
  // `command -v` answers relative to the session directory when PATH holds a relative entry.
  return await probe.realpath(resolved, cwd) === '/usr/bin/python3' && !(await probe.hasCommandLineTools());
}

/**
 * The Python 3 command the agent can actually run in `cwd`, or undefined.
 *
 * Asked in the agent's own shell, PATH and working directory, and answered by
 * running Python, so a version-manager shim with no version selected, a broken
 * install, Python 2, a stand-in or a project-relative PATH entry is judged as the
 * agent will meet it. The probe always passes arguments, and the one stand-in that
 * acts even then is recognised first and never run.
 */
export async function pythonCommand(cwd: string, probe: ScriptProbe): Promise<string | undefined> {
  for (const name of ['python3', 'python']) {
    const resolved = (await probe.run(`command -v ${name}`, cwd))?.trim().split('\n')[0];
    if (!resolved || await hasSideEffects(resolved, cwd, probe)) continue;
    if ((await probe.run(`${name} ${PROBE_SCRIPT}`, cwd))?.trim() === PROBE_OUTPUT) return name;
  }
  return undefined;
}

/**
 * Scripting languages for one-off scripts, the preferred one first: Python when the
 * agent can run it, and Node always, since Cockpit runs on it.
 */
export async function scriptingLanguages(cwd: string, probe?: ScriptProbe): Promise<string[]> {
  const python = await pythonCommand(cwd, probe ?? await localProbe());
  return python ? [python, 'node'] : ['node'];
}

const PROBE_TIMEOUT_MS = 3000;

/** End `pid` and everything it started: a shim's children may hold the output pipe open. */
function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true })
        .once('error', () => undefined);
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    // Already gone.
  }
}

type PiShell = ReturnType<typeof import('@earendil-works/pi-coding-agent').getShellConfig>;

/** How to hand `script` to the shell Pi found: as an argument, on stdin, or in the variable its Git Bash runner reads. */
export function shellInvocation(shell: PiShell, script: string, variable: string): { args: string[]; env: Record<string, string>; stdin?: string } {
  switch (shell.commandTransport) {
    case 'stdin': return { args: shell.args, env: {}, stdin: script };
    case 'env': return { args: shell.args, env: { [variable]: script } };
    default: return { args: [...shell.args, script], env: {} };
  }
}

async function localProbe(): Promise<ScriptProbe> {
  // The shell Pi's bash tool spawns: /bin/bash -c on Unix, Git Bash on Windows.
  const { getShellConfig, SHELL_COMMAND_ENV_VAR } = await import('@earendil-works/pi-coding-agent');
  return {
    platform: process.platform,
    run: (script, cwd) => new Promise((resolve) => {
      let shell: PiShell;
      try {
        shell = getShellConfig();
      } catch {
        resolve(undefined);
        return;
      }
      const { args, env, stdin } = shellInvocation(shell, script, SHELL_COMMAND_ENV_VAR);
      // Its own process group, so a timeout can end the whole tree.
      const child = spawn(shell.shell, args, {
        cwd, env: { ...sanitizedSpawnEnv(), ...env }, stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true,
      });
      let out = '';
      let settled = false;
      // Our own deadline: the result does not wait for every descendant to close the pipe.
      const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS);
      const onDeadline = () => {
        if (child.pid) killTree(child.pid);
        settle(undefined);
      };
      const settle = (value: string | undefined) => {
        if (settled) return;
        settled = true;
        deadline.removeEventListener('abort', onDeadline);
        resolve(value);
      };
      deadline.addEventListener('abort', onDeadline, { once: true });
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { out += chunk; });
      child.on('error', () => settle(undefined));
      child.on('close', (code) => settle(code === 0 ? out : undefined));
      child.stdin?.on('error', () => undefined);
      if (stdin !== undefined) child.stdin?.end(stdin);
    }),
    async hasCommandLineTools() {
      try {
        await promisify(execFile)('xcode-select', ['-p'], { timeout: PROBE_TIMEOUT_MS });
        return true;
      } catch {
        return false;
      }
    },
    realpath: (path, cwd) => realpath(resolve(cwd, path)).catch(() => resolve(cwd, path)),
  };
}

/** The current branch of `cwd`, or undefined outside a git repository. Never throws. */
export async function gitBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 3000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function systemPrompt(environment: string, windows = isWindows): string {
  return [...Object.values(sections(windows)), environment].join('\n\n');
}

/** The environment block for `cwd` as it is now. */
export async function currentEnvironment(cwd: string, now = new Date()): Promise<string> {
  return environmentBlock({
    cwd, now, platform: `${platform()} ${release()}`, branch: await gitBranch(cwd), scripting: await scriptingLanguages(cwd),
  });
}
