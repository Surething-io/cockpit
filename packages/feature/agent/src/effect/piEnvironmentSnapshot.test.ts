import { describe, expect, it } from 'vitest';
import { ENVIRONMENT_BASELINE_ENTRY, ENVIRONMENT_UPDATE_MESSAGE, type EnvironmentEntry, environmentUpdate, planEnvironment } from './piEnvironmentSnapshot';

const env = (date: string, branch = 'main') => `# Environment\n- Working directory: /w\n- Today's date: ${date}\n- Git branch: ${branch}\n- Scripting languages: python3, node`;
const baseline = (block: string, id = 'b'): EnvironmentEntry => ({ type: 'custom', id, customType: ENVIRONMENT_BASELINE_ENTRY, data: { block } });
const update = (block: string, id: string): EnvironmentEntry => ({ type: 'custom_message', id, customType: ENVIRONMENT_UPDATE_MESSAGE, details: { block } });
const message = (id: string): EnvironmentEntry => ({ type: 'message', id });
const compaction = (id: string, firstKeptEntryId: string): EnvironmentEntry => ({ type: 'compaction', id, firstKeptEntryId });

describe('environment snapshot', () => {
  it('records the environment of a new session and prompts with it', () => {
    expect(planEnvironment([], env('2026-12-09'))).toEqual({ prompt: env('2026-12-09'), recordBaseline: true });
  });

  it('resumes with the same system prompt and says nothing when nothing changed', () => {
    expect(planEnvironment([baseline(env('2026-12-09')), message('m1')], env('2026-12-09'))).toEqual({ prompt: env('2026-12-09'), recordBaseline: false });
  });

  it('keeps the system prompt and sends the whole current environment', () => {
    const plan = planEnvironment([baseline(env('2026-12-09')), message('m1')], env('2026-12-10', 'feat'));
    expect(plan.prompt).toBe(env('2026-12-09'));
    expect(plan.update?.block).toBe(env('2026-12-10', 'feat'));
    expect(plan.update?.text).toContain(env('2026-12-10', 'feat'));
  });

  it('does not repeat an update the model has already seen', () => {
    const branch = [baseline(env('2026-12-09')), message('m1'), update(env('2026-12-10'), 'u1'), message('m2')];
    expect(planEnvironment(branch, env('2026-12-10')).update).toBeUndefined();
    expect(planEnvironment(branch, env('2026-12-09')).update?.text).toContain("Today's date: 2026-12-09");
  });

  it('says it again once compaction summarized the update away, not when it was kept', () => {
    const summarized = [baseline(env('2026-12-09')), message('m1'), update(env('2026-12-10'), 'u1'), message('m2'), message('m3'), compaction('c1', 'm3')];
    expect(planEnvironment(summarized, env('2026-12-10')).update?.block).toBe(env('2026-12-10'));
    const kept = [baseline(env('2026-12-09')), message('m1'), update(env('2026-12-10'), 'u1'), message('m2'), compaction('c1', 'u1')];
    expect(planEnvironment(kept, env('2026-12-10')).update).toBeUndefined();
  });

  it('stands on the latest update in context alone when an earlier one was summarized away', () => {
    // Scripting changed first, then only the date; compaction kept the second update only.
    const noPython = env('2026-12-10').replace('python3, node', 'node');
    const branch = [baseline(env('2026-12-09')), message('m1'), update(env('2026-12-09').replace('python3, node', 'node'), 'u1'), message('m2'),
      update(noPython, 'u2'), message('m3'), compaction('c1', 'u2')];
    expect(planEnvironment(branch, noPython).update).toBeUndefined();
    expect(environmentUpdate(env('2026-12-09'), noPython)).toContain('- Scripting languages: node');
  });

  it('tells a run that sends no earlier history, which cannot see earlier updates', () => {
    const branch = [baseline(env('2026-12-09')), message('m1'), update(env('2026-12-10'), 'u1'), message('m2')];
    expect(planEnvironment(branch, env('2026-12-10')).update).toBeUndefined();
    expect(planEnvironment(branch, env('2026-12-10'), { isolated: true }).update?.block).toBe(env('2026-12-10'));
    expect(planEnvironment(branch, env('2026-12-09'), { isolated: true }).update).toBeUndefined();
  });

  it('says nothing when the environment is what the model already knows', () => {
    expect(environmentUpdate(env('2026-12-09'), env('2026-12-09'))).toBeUndefined();
  });
});
