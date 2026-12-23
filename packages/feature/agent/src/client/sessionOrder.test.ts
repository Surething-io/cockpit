import { describe, expect, it } from 'vitest';
import { sectionSessionsByStatus, sortSessionsForDisplay } from './sessionOrder';

describe('sortSessionsForDisplay', () => {
  it('puts running sessions before completed unread ones, then the rest', () => {
    const sessions = [
      { id: 'running-newer', status: 'loading', lastActive: 400 },
      { id: 'normal-newest', status: 'normal', lastActive: 500 },
      { id: 'done-older', status: 'unread', lastActive: 100 },
      { id: 'running-older', status: 'loading', lastActive: 200 },
      { id: 'done-newer', status: 'unread', lastActive: 300 },
    ];

    expect(sortSessionsForDisplay(sessions).map((session) => session.id)).toEqual([
      'running-newer',
      'running-older',
      'done-newer',
      'done-older',
      'normal-newest',
    ]);
    expect(sessions.map((session) => session.id)).toEqual([
      'running-newer',
      'normal-newest',
      'done-older',
      'running-older',
      'done-newer',
    ]);
  });
});

describe('sectionSessionsByStatus', () => {
  it('splits into running, unread and recent, newest first in each', () => {
    const sections = sectionSessionsByStatus([
      { id: 'r1', status: 'normal', lastActive: 1 },
      { id: 'u', status: 'unread', lastActive: 2 },
      { id: 'r2', lastActive: 9 },
      { id: 'g', status: 'loading', lastActive: 0 },
    ]);
    expect(sections.map((s) => [s.id, s.items.map((item) => item.id)])).toEqual([
      ['running', ['g']], ['unread', ['u']], ['recent', ['r2', 'r1']],
    ]);
  });

  it('leaves out empty sections', () => {
    expect(sectionSessionsByStatus([{ status: 'normal', lastActive: 1 }]).map((s) => s.id)).toEqual(['recent']);
    expect(sectionSessionsByStatus([])).toEqual([]);
  });
});
