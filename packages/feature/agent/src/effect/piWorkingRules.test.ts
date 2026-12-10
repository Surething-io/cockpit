import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { environmentBlock, gitBranch, SYSTEM_PROMPT_SECTIONS, systemPrompt } from './piWorkingRules';

describe('Cockpit system prompt', () => {
  it('names date, platform and branch, and nothing that changes within a session', () => {
    const block = environmentBlock({ cwd: '/w', now: new Date('2026-12-09T23:59:00Z'), platform: 'darwin 25', branch: 'main' });
    expect(block).toBe('# Environment\n- Working directory: /w\n- Today\'s date: 2026-12-09\n- Platform: darwin 25\n- Git branch: main');
    expect(environmentBlock({ cwd: '/w', now: new Date(0), platform: 'linux' })).toContain('Not a git repository');
  });

  it('reads the branch of a repository and nothing elsewhere', async () => {
    expect(await gitBranch(process.cwd())).toBeTruthy();
    expect(await gitBranch(tmpdir())).toBeUndefined();
  });

  it('covers how to work, act with care, use the tools and report, and ends with the environment', () => {
    const prompt = systemPrompt('# Environment\n- x');
    for (const phrase of ['Reply in the user\'s language', 'what you verified', 'change approach', 'Do what was asked',
      'Ask before anything hard to undo', 'outside the repository', 'independent tool calls together', 'must match the current file exactly',
      'path:line', 'subagent tool']) {
      expect(prompt).toContain(phrase);
    }
    expect(prompt.startsWith(SYSTEM_PROMPT_SECTIONS.identity)).toBe(true);
    expect(prompt.endsWith('# Environment\n- x')).toBe(true);
  });
});
