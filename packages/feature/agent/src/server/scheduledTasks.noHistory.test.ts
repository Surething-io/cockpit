/**
 * "Independent task" must survive the trip from the chat tab to a scheduled fire.
 *
 * It never did: the flag lives in the POST body the browser sends, and the scheduler
 * dispatches in-process with its own params — so a session with the box ticked still
 * replayed its whole transcript on every fire. Cover the derivation directly.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const CWD = '/Users/x/proj';
const SID = 'sess-independent';
const PLAIN_SID = 'sess-plain';

let home: string;
let readSessionNoHistory: typeof import('./scheduledTasks').readSessionNoHistory;
let encodePath: (p: string) => string;

beforeAll(async () => {
  // COCKPIT_HOME is read at paths.ts module load, so it must be set before the import.
  home = mkdtempSync(join(tmpdir(), 'cockpit-home-'));
  process.env.COCKPIT_HOME = home;

  ({ encodePath } = await import('@cockpit/shared-utils'));
  const projectDir = join(home, 'projects', encodePath(CWD));
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(
    join(projectDir, 'session.json'),
    JSON.stringify({ sessions: [SID, PLAIN_SID], noHistories: { [SID]: true } }),
    'utf-8',
  );

  ({ readSessionNoHistory } = await import('./scheduledTasks'));
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  delete process.env.COCKPIT_HOME;
});

import { supportsIndependentTask } from '../shared/independentTask';

const task = (sessionId: string) =>
  ({ cwd: CWD, sessionId }) as unknown as import('./scheduledTasks').ScheduledTask;

describe('readSessionNoHistory (scheduled fire honors "independent task")', () => {
  it('reads the toggle at fire time for every Built-in Agent engine', async () => {
    for (const engine of ['ollama', 'deepseek', 'kimi', 'glm']) {
      expect(await readSessionNoHistory(task(SID), engine)).toBe(true);
    }
  });

  it('is false for a session that never ticked the box', async () => {
    expect(await readSessionNoHistory(task(PLAIN_SID), 'ollama')).toBe(false);
  });

  it('reads it for claude, which honors it by stashing the transcript', async () => {
    expect(await readSessionNoHistory(task(SID), 'claude')).toBe(true);
  });

  it('reads it for codex, which honors it by stashing the rollout', async () => {
    expect(await readSessionNoHistory(task(SID), 'codex')).toBe(true);
  });

  // Contract: a scheduled fire honors the toggle for exactly the engines the composer offers
  // it for (shared/independentTask.ts) — every ChatEngine, so none can show it and drop it.
  it('reads it for every engine the composer offers the toggle on', async () => {
    const engines: Record<import('../client/types').ChatEngine, true> = {
      claude: true, codex: true, grok: true, agy: true, ollama: true, kimi: true, deepseek: true, glm: true, ark: true, bailian: true,
    };
    for (const engine of Object.keys(engines)) {
      expect(supportsIndependentTask(engine), engine).toBe(true);
      expect(await readSessionNoHistory(task(SID), engine), engine).toBe(true);
    }
  });

  it('stays false for an engine on neither path, mirroring the client gate', async () => {
    expect(await readSessionNoHistory(task(SID), 'nonesuch')).toBe(false);
  });

  it('is false when the project has no state file at all', async () => {
    const orphan = { cwd: '/Users/x/never-opened', sessionId: SID } as unknown as import('./scheduledTasks').ScheduledTask;
    expect(await readSessionNoHistory(orphan, 'ollama')).toBe(false);
  });
});
