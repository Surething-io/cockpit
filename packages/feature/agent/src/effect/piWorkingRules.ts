/**
 * What Cockpit adds to every Pi session's system prompt.
 *
 * Pi's own prompt explains its tools (how to call read, edit, bash) and nothing
 * about how to work. Frontier models bring that habit with them; smaller local
 * ones do not, and it showed: a failing call retried dozens of times with small
 * variations, an inference written down as a verified finding, scratch files left
 * in the repository. These rules state that discipline once, task-agnostic.
 *
 * Everything here must stay stable for the length of a session: the system prompt
 * is the start of every request, and a change anywhere in it costs the whole
 * prompt cache (on a local model, re-reading a 150K-token context). Hence the
 * environment block carries the date, the platform and the branch, but not the
 * working-tree state, which changes with every edit.
 */
import { execFile } from 'node:child_process';
import { platform, release } from 'node:os';
import { promisify } from 'node:util';

export const WORKING_RULES = `How to work:
- Read the code you are about to change, and base every claim on something you read or ran.
- In reports and summaries, keep what you verified (ran a command, read the code) apart from what you infer, and say which is which.
- When a call fails, read the error and change approach instead of repeating the call with small variations. If the same error comes back twice, stop and find out why (re-read the file, look up what actually exists) before trying again.
- Do what was asked. No unrequested features, refactors or new files; prefer editing existing files.
- Put scratch scripts and experiments outside the repository (for example under /tmp) and remove them when you are done.
- Ask before anything hard to undo or visible to others: deleting files or branches, rewriting history, pushing, publishing, changing shared configuration.
- Make independent tool calls together in one turn, such as reading several files at once.
- Refer to code as path:line.
- When you finish, say what changed and how you checked it; if something is unchecked, say so.`;

/** Facts about where the session runs that the model cannot see for itself. */
export function environmentBlock(env: { cwd: string; now: Date; platform: string; branch?: string }): string {
  return [
    'Environment:',
    `- Working directory: ${env.cwd}`,
    `- Today's date: ${env.now.toISOString().slice(0, 10)}`,
    `- Platform: ${env.platform}`,
    env.branch ? `- Git branch: ${env.branch}` : '- Not a git repository',
  ].join('\n');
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

export async function sessionEnvironment(cwd: string, now = new Date()): Promise<string> {
  return environmentBlock({ cwd, now, platform: `${platform()} ${release()}`, branch: await gitBranch(cwd) });
}
