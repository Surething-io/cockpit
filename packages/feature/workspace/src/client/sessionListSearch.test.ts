import { describe, expect, it } from 'vitest';
import type { GlobalSession, RecentSessionInfo, ScheduledTask } from '@cockpit/feature-agent';
import { buildColumnPullRequestRows, filterPullRequestRows, filterSessions, filterTasks, type TitleOf } from './sessionListSearch';

const titleOf: TitleOf = (s) => s.title || s.sessionId;

const session = (over: Partial<GlobalSession> & Pick<GlobalSession, 'cwd' | 'sessionId'>): GlobalSession => ({
  lastActive: 0,
  status: 'normal',
  ...over,
});

describe('filterSessions', () => {
  const sessions = [
    session({ cwd: '/w/cockpit', sessionId: 'a', title: 'Fix login', lastUserMessage: 'the token expires' }),
    session({ cwd: '/w/glasser', sessionId: 'b', title: 'Refactor billing' }),
  ];

  it('returns everything for a blank keyword', () => {
    expect(filterSessions(sessions, '  ', titleOf)).toHaveLength(2);
  });

  it('matches title, last message and project, case-insensitively', () => {
    expect(filterSessions(sessions, 'LOGIN', titleOf).map((s) => s.sessionId)).toEqual(['a']);
    expect(filterSessions(sessions, 'token', titleOf).map((s) => s.sessionId)).toEqual(['a']);
    expect(filterSessions(sessions, 'glasser', titleOf).map((s) => s.sessionId)).toEqual(['b']);
  });

  it('searches the effective title, not only the snapshot one', () => {
    const renamed: TitleOf = (s) => (s.sessionId === 'b' ? 'Payments cleanup' : titleOf(s));
    expect(filterSessions(sessions, 'payments', renamed).map((s) => s.sessionId)).toEqual(['b']);
  });
});

describe('filterPullRequestRows', () => {
  const prSession = (sessionId: string, cwd: string, repo: string, number: number, title: string): RecentSessionInfo => ({
    cwd, sessionId, lastActive: number, status: 'normal', title: `session ${sessionId}`,
    pullRequests: [{ url: `https://github.com/${repo}/pull/${number}`, repo, number, title }],
  });
  const rows = buildColumnPullRequestRows(
    [
      prSession('s1', '/w/cockpit', 'acme/cockpit', 12, 'Add search box'),
      prSession('s2', '/w/site', 'acme/site', 7, 'Fix footer'),
    ],
    [],
    titleOf,
  );

  it('matches by number, repo#number and URL', () => {
    expect(filterPullRequestRows(rows, '#12', titleOf).map((r) => r.number)).toEqual([12]);
    expect(filterPullRequestRows(rows, 'site#7', titleOf).map((r) => r.number)).toEqual([7]);
    expect(filterPullRequestRows(rows, 'https://github.com/acme/cockpit/pull/12', titleOf).map((r) => r.number)).toEqual([12]);
    expect(filterPullRequestRows(rows, 'site#12', titleOf)).toEqual([]);
  });

  it('otherwise matches PR title, repo, project and linked session titles', () => {
    expect(filterPullRequestRows(rows, 'footer', titleOf).map((r) => r.number)).toEqual([7]);
    expect(filterPullRequestRows(rows, 'acme/cockpit', titleOf).map((r) => r.number)).toEqual([12]);
    expect(filterPullRequestRows(rows, 'session s2', titleOf).map((r) => r.number)).toEqual([7]);
  });

  it('overlays live status on the fetched sessions', () => {
    const live = [session({ cwd: '/w/site', sessionId: 's2', status: 'loading' })];
    const withLive = buildColumnPullRequestRows(
      [prSession('s2', '/w/site', 'acme/site', 7, 'Fix footer')], live, titleOf,
    );
    expect(withLive[0].links[0].session.status).toBe('loading');
    expect(withLive[0].links[0].session.pullRequests).toHaveLength(1);
  });
});

describe('filterTasks', () => {
  const task = (id: string, cwd: string, over: Partial<ScheduledTask>): ScheduledTask => ({
    id, cwd, tabId: 't', sessionId: `s-${id}`, message: '', type: 'interval',
    nextFireTime: 0, paused: false, createdAt: 0, ...over,
  });
  const tasks = [
    task('a', '/w/cockpit', { message: 'run the nightly report' }),
    task('b', '/w/site', { taskFile: '/w/site/tasks/deploy.md', resolvedPrompt: 'Read the task file first' }),
  ];

  it('matches the dispatched instruction, the task file and the project', () => {
    expect(filterTasks(tasks, 'nightly').map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(tasks, 'read the task').map((t) => t.id)).toEqual(['b']);
    expect(filterTasks(tasks, 'deploy.md').map((t) => t.id)).toEqual(['b']);
    expect(filterTasks(tasks, 'cockpit').map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(tasks, '')).toHaveLength(2);
  });
});
