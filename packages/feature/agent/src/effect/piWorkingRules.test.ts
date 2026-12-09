import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { environmentBlock, gitBranch, WORKING_RULES } from './piWorkingRules';

describe('working rules', () => {
  it('names date, platform and branch, and nothing that changes within a session', () => {
    const block = environmentBlock({ cwd: '/w', now: new Date('2026-12-09T23:59:00Z'), platform: 'darwin 25', branch: 'main' });
    expect(block).toBe('Environment:\n- Working directory: /w\n- Today\'s date: 2026-12-09\n- Platform: darwin 25\n- Git branch: main');
    expect(environmentBlock({ cwd: '/w', now: new Date(0), platform: 'linux' })).toContain('Not a git repository');
  });

  it('reads the branch of a repository and nothing elsewhere', async () => {
    expect(await gitBranch(process.cwd())).toBeTruthy();
    expect(await gitBranch(tmpdir())).toBeUndefined();
  });

  it('covers verification, changing course and scope', () => {
    for (const phrase of ['what you verified', 'change approach', 'Do what was asked', 'outside the repository', 'Ask before']) {
      expect(WORKING_RULES).toContain(phrase);
    }
  });
});
