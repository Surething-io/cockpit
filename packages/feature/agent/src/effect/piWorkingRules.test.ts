import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { environmentBlock, gitBranch, pythonCommand, type ScriptProbe, scriptingLanguages, shellInvocation, SYSTEM_PROMPT_SECTIONS, systemPrompt, WINDOWS_COMMANDS } from './piWorkingRules';

describe('Cockpit system prompt', () => {
  it('names date, platform and branch, and nothing that changes within a session', () => {
    const block = environmentBlock({ cwd: '/w', now: new Date('2026-12-09T23:59:00Z'), platform: 'darwin 25', branch: 'main', scripting: ['python3', 'node'] });
    expect(block).toBe('# Environment\n- Working directory: /w\n- Today\'s date: 2026-12-09\n- Platform: darwin 25\n- Git branch: main\n- Scripting languages: python3, node');
    expect(environmentBlock({ cwd: '/w', now: new Date(0), platform: 'linux', scripting: ['node'] })).toContain('Not a git repository');
  });

  it('reads the branch of a repository and nothing elsewhere', async () => {
    expect(await gitBranch(process.cwd())).toBeTruthy();
    expect(await gitBranch(tmpdir())).toBeUndefined();
  });

  it('covers how to work, act with care, use the tools and report, and ends with the environment', () => {
    const prompt = systemPrompt('# Environment\n- x');
    for (const phrase of ['Reply in the user\'s language', 'what you verified', 'change approach', 'Do what was asked',
      'Ask before anything hard to undo', 'outside the repository', 'independent tool calls together', 'must match the current file exactly',
      'path:line', 'subagent tool', 'Write it in Python when the scripting languages listed under Environment include it, otherwise in Node']) {
      expect(prompt).toContain(phrase);
    }
    expect(prompt.startsWith(SYSTEM_PROMPT_SECTIONS.identity)).toBe(true);
    expect(prompt.endsWith('# Environment\n- x')).toBe(true);
  });

  it('prefers PowerShell and the Windows temp folder on Windows only', () => {
    const windows = systemPrompt('# Environment', true);
    expect(windows).toContain(WINDOWS_COMMANDS);
    expect(windows).toContain('$env:TEMP');
    expect(windows).not.toContain('/tmp');
    const posix = systemPrompt('# Environment', false);
    expect(posix).toContain('/tmp');
    expect(posix).not.toMatch(/powershell|\$env:/i);
  });
});

describe('handing a script to the shell Pi found', () => {
  const script = 'printf "%s|" "two words"\necho $((1 + 1))';

  it.skipIf(process.platform === 'win32').each([
    ['an argument', { args: ['-c'] }],
    ['stdin', { args: ['-s'], commandTransport: 'stdin' as const }],
    // What Pi returns for Git Bash: a runner that reads the script from the variable.
    ['the environment', { args: ['-c', 'eval -- "$PROBE_SCRIPT"'], commandTransport: 'env' as const }],
  ])('runs it as %s', (_, config) => {
    const { args, env, stdin } = shellInvocation({ shell: '/bin/bash', ...config }, script, 'PROBE_SCRIPT');
    expect(execFileSync('/bin/bash', args, { env: { ...process.env, ...env }, input: stdin, encoding: 'utf8' })).toBe('two words|2\n');
  });

  it('runs in the shell of this machine, Git Bash on Windows', async () => {
    const { getShellConfig, SHELL_COMMAND_ENV_VAR } = await import('@earendil-works/pi-coding-agent');
    const shell = getShellConfig();
    const { args, env, stdin } = shellInvocation(shell, script, SHELL_COMMAND_ENV_VAR);
    expect(execFileSync(shell.shell, args, { env: { ...process.env, ...env }, input: stdin, encoding: 'utf8' })).toBe('two words|2\n');
  });
});

describe('scripting languages', () => {
  /**
   * A machine where `found` maps a command name to where the shell finds it, and
   * `runs` maps a name to the Python major version it runs.
   */
  const machine = (platform: NodeJS.Platform, found: Record<string, string>, runs: Record<string, number>, installed: { commandLineTools?: boolean; links?: Record<string, string> } = {}) => {
    const calls: string[] = [];
    const probe: ScriptProbe = {
      platform,
      run: async (script, cwd) => {
        calls.push(`${cwd}$ ${script}`);
        const lookup = /^command -v (\S+)$/.exec(script);
        if (lookup) return found[lookup[1]] ? `${found[lookup[1]]}\n` : undefined;
        const major = runs[script.split(' ')[0]];
        return major ? `${major * 10000 + 1337}\n` : undefined;
      },
      hasCommandLineTools: async () => installed.commandLineTools ?? false,
      realpath: async (path, cwd) => {
        const absolute = path.startsWith('/') ? path : `${cwd}/${path}`;
        return installed.links?.[absolute] ?? absolute;
      },
    };
    const executed = () => calls.filter((call) => call.includes(' -c '));
    return { probe, calls, executed };
  };

  it('offers Python first when it runs, and node always', async () => {
    expect(await scriptingLanguages('/w', machine('linux', { python3: '/usr/bin/python3' }, { python3: 3 }).probe)).toEqual(['python3', 'node']);
    expect(await scriptingLanguages('/w', machine('linux', {}, {}).probe)).toEqual(['node']);
  });

  it('accepts python when that is the name Python 3 has, and refuses Python 2', async () => {
    expect(await pythonCommand('/w', machine('linux', { python: '/usr/bin/python' }, { python: 3 }).probe)).toBe('python');
    expect(await pythonCommand('/w', machine('linux', { python: '/usr/bin/python' }, { python: 2 }).probe)).toBeUndefined();
    expect(await pythonCommand('/w', machine('linux', { python3: '/usr/bin/python3', python: '/usr/bin/python' }, { python3: 3, python: 2 }).probe)).toBe('python3');
  });

  it('asks in the session directory and counts only a python3 that actually runs', async () => {
    const shim = machine('linux', { python3: '/home/u/.pyenv/shims/python3' }, {});
    expect(await pythonCommand('/project', shim.probe)).toBeUndefined();
    expect(shim.calls.every((call) => call.startsWith('/project$ '))).toBe(true);
  });

  it('never runs the macOS stand-in without the developer tools', async () => {
    const stub = machine('darwin', { python3: '/usr/bin/python3' }, { python3: 3 });
    expect(await pythonCommand('/w', stub.probe)).toBeUndefined();
    expect(stub.executed()).toEqual([]);
    expect(await pythonCommand('/w', machine('darwin', { python3: '/usr/bin/python3' }, { python3: 3 }, { commandLineTools: true }).probe)).toBe('python3');
    expect(await pythonCommand('/w', machine('darwin', { python3: '/opt/homebrew/bin/python3' }, { python3: 3 }).probe)).toBe('python3');
  });

  it('never runs the macOS stand-in through a symlink either', async () => {
    const linked = machine('darwin', { python3: '/usr/local/bin/python3' }, { python3: 3 }, { links: { '/usr/local/bin/python3': '/usr/bin/python3' } });
    expect(await pythonCommand('/w', linked.probe)).toBeUndefined();
    expect(linked.executed()).toEqual([]);
  });

  it('resolves a relative PATH entry from the session directory before that check', async () => {
    const relative = machine('darwin', { python3: 'bin/python3' }, { python3: 3 }, { links: { '/project/bin/python3': '/usr/bin/python3' } });
    expect(await pythonCommand('/project', relative.probe)).toBeUndefined();
    expect(relative.executed()).toEqual([]);
  });

  it('judges Windows aliases by running them, wherever Python was installed from', async () => {
    const aliases = '/c/Users/u/AppData/Local/Microsoft/WindowsApps';
    // Store stand-ins only fail when given arguments; an installed Python behind the same aliases runs.
    expect(await pythonCommand('/w', machine('win32', { python3: `${aliases}/python3`, python: `${aliases}/python` }, {}).probe)).toBeUndefined();
    expect(await pythonCommand('/w', machine('win32', { python3: `${aliases}/python3` }, { python3: 3 }).probe)).toBe('python3');
    expect(await pythonCommand('/w', machine('win32', { python3: `${aliases}/python3`, python: '/c/Python312/python' }, { python: 3 }).probe)).toBe('python');
  });

  it('probes this machine through the agent shell without throwing', async () => {
    expect(await scriptingLanguages(process.cwd())).toContain('node');
  }, 15000);

  it.skipIf(process.platform === 'win32')('gives up on a python3 whose children keep the output open, within the deadline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'probe-shim-'));
    // Like a shim that starts a long-lived child sharing its stdout.
    await writeFile(join(dir, 'python3'), '#!/bin/sh\nsleep 30 &\nsleep 30\n', { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    try {
      const started = Date.now();
      expect(await scriptingLanguages(process.cwd())).not.toContain('python3');
      expect(Date.now() - started).toBeLessThan(6000);
    } finally {
      process.env.PATH = path;
      await rm(dir, { recursive: true, force: true });
    }
  }, 20000);
});
