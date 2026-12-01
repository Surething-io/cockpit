import { describe, expect, it } from 'vitest';
import type { StreamEvent } from './applyStreamEvent';
import { createTaskLineage } from './taskLineage';

const started = (task_id: string, parent_task_id?: string): StreamEvent =>
  ({ type: 'system', subtype: 'task_started', task_id, ...(parent_task_id ? { parent_task_id } : {}) });
const done = (task_id: string): StreamEvent => ({ type: 'system', subtype: 'task_notification', task_id, status: 'completed' });

describe('createTaskLineage', () => {
  it('routes a main-thread task to main', () => {
    const l = createTaskLineage();
    l.observe(started('agent'));
    expect(l.reportsToMain(done('agent'))).toBe(true);
  });

  it('suppresses a task whose launching sub-agent is still running', () => {
    const l = createTaskLineage();
    l.observe(started('run'));
    l.observe(started('reviewer', 'run'));
    l.observe(started('bash', 'reviewer'));
    expect(l.reportsToMain(done('bash'))).toBe(false);
    expect(l.reportsToMain(done('reviewer'))).toBe(false);
  });

  it('routes an orphan to main once its launcher has ended', () => {
    const l = createTaskLineage();
    l.observe(started('run'));
    l.observe(started('reviewer', 'run'));
    l.observe(done('run'));
    expect(l.reportsToMain(done('reviewer'))).toBe(true);
  });

  it('treats an unknown launcher as no launcher', () => {
    const l = createTaskLineage();
    l.observe(started('bash', 'never-seen'));
    expect(l.reportsToMain(done('bash'))).toBe(true);
    expect(l.reportsToMain(done('not-started-either'))).toBe(true);
  });
});
