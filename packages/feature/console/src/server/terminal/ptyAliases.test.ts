import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect } from 'effect';
import { spawn } from 'node-pty';
import { beforeEach, describe, expect, it } from 'vitest';
import { getGlobalAliasesPath } from '@cockpit/shared-utils';
import { preparePtyAliases } from './ptyAliases';

const home = process.env.HOME!;
const file = getGlobalAliasesPath();
const env = { HOME: home, PATH: '/bin:/usr/bin', TERM: 'dumb', GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', NODE_ENV: 'test' as const };
const prepare = (file: string, args: string[], extra = {}) =>
  Effect.runPromise(preparePtyAliases({ file, args, env: { ...env, ...extra } }));

async function runShell(launch: Awaited<ReturnType<typeof prepare>>, commands: string[]): Promise<string> {
  const pty = spawn(launch.file, launch.args, { cwd: home, env: launch.env, cols: 160, rows: 30 });
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => {
      pty.kill();
      reject(new Error('Shell timeout: ' + output));
    }, 5000);
    pty.onData(data => { output += data; });
    pty.onExit(({ exitCode }) => {
      clearTimeout(timeout);
      if (exitCode !== 0) reject(new Error('Shell exited with ' + exitCode + ': ' + output));
      else resolve(output);
    });
    pty.write([...commands, 'exit $?', ''].join('\r'));
  });
}

describe.skipIf(process.platform === 'win32')('interactive Console aliases in a real PTY', () => {
  const dotdir = join(home, 'custom dotfiles');
  beforeEach(() => {
    mkdirSync(dotdir, { recursive: true });
    writeFileSync(join(dotdir, '.zshenv'), 'export STARTED=env\n');
    writeFileSync(join(dotdir, '.zprofile'), 'STARTED+=profile\n');
    writeFileSync(join(dotdir, '.zshrc'), 'STARTED+=rc\nalias greet="echo local"\n');
    writeFileSync(join(dotdir, '.zlogin'), 'STARTED+=login\n');
    writeFileSync(join(home, '.bash_profile'), 'STARTED=profile\nalias greet="echo local"\n');
    writeFileSync(join(home, '.bashrc'), 'STARTED=rc\n');
  });
  for (const shell of ['zsh', 'bash']) {
    const exe = '/bin/' + shell;
    it.skipIf(!existsSync(exe))(`${shell} loads login files and runs a quoted gclone only on invocation`, async () => {
      const repo = join(home, shell + '.git');
      execFileSync('git', ['init', '-q', '--bare', repo], { env, cwd: home });
      const url = 'https://github.com/owner/' + shell + '.git';
      writeFileSync(join(home, '.gitconfig'), `[url "file://${repo}"]\n  insteadOf = ${url}\n`);
      const gclone = `/bin/bash -c 'p=\${1%/}; p=\${p%.git}; [[ $p =~ ^(https://github[.]com/|git@github[.]com:)([A-Za-z0-9-]+/[A-Za-z0-9_.-]+)$ && \${p##*/} != . && \${p##*/} != .. ]] || exit 1; git clone -- "$1" "\${BASH_REMATCH[2]}"' gclone`;
      writeFileSync(file, JSON.stringify({
        gclone, greet: "printf 'global:%s\\n'", unused: "echo 'x' \"$(touch surprise)\"\ntouch surprise",
        'bad; touch surprise': 'ignored', 'oops': 'echo x\0touch surprise',
      }));
      const launch = await prepare(exe, ['-l'], { ZDOTDIR: dotdir });
      const result = await runShell(launch, [
        'echo "$STARTED|$ZDOTDIR" > startup',
        'greet "two words" > greeting',
        'gclone ' + url,
      ]);
      const expected = shell === 'zsh' ? 'envprofilerclogin' : 'profile';
      expect(readFileSync(join(home, 'startup'), 'utf8').trim(), result).toBe(expected + '|' + dotdir);
      expect(readFileSync(join(home, 'greeting'), 'utf8').trim()).toBe('global:two words');
      expect(existsSync(join(home, 'owner', shell, '.git'))).toBe(true);
      expect(existsSync(join(home, 'surprise'))).toBe(false);
    }, 10000);

    it.skipIf(!existsSync(exe))(`${shell} opened as a Console command loads the latest aliases after its rc`, async () => {
      writeFileSync(file, JSON.stringify({ 'hello-world': 'echo "$STARTED"' }));
      const wrapped = await prepare('/bin/bash', ['--login', '-c', shell], { ZDOTDIR: dotdir });
      await runShell(wrapped, ['hello-world > greeting']);
      expect(readFileSync(join(home, 'greeting'), 'utf8').trim()).toBe(shell === 'zsh' ? 'envrc' : 'rc');
      writeFileSync(file, JSON.stringify({ 'hello-world': 'echo updated' }));
      await runShell(await prepare(exe, ['-i']), ['hello-world > greeting']);
      expect(readFileSync(join(home, 'greeting'), 'utf8').trim()).toBe('updated');
    }, 15000);
  }
});

it('keeps scripts, one-shot commands, other PTYs and empty or invalid maps on the original launch path', async () => {
  writeFileSync(file, '{"x":"echo x"}');
  for (const command of ['bash -c "echo x"', 'zsh -f', 'bash ./x', 'bash && echo x', 'vim', 'python', 'bash -i\necho x']) {
    const args = ['--login', '-c', command];
    expect(await prepare('/bin/zsh', args)).toEqual({ file: '/bin/zsh', args, env });
  }
  for (const json of ['{}', '{broken']) {
    writeFileSync(file, json);
    expect(await prepare('/bin/bash', ['--login'])).toEqual({ file: '/bin/bash', args: ['--login'], env });
    expect(readFileSync(file, 'utf8')).toBe(json);
  }
});
