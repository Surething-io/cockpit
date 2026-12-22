import { describe, expect, it } from 'vitest';
import { taskFolderOf } from './ScheduledTasksPanel';

describe('taskFolderOf — what "Add from a folder" schedules', () => {
  it('reads a folder as its TASK.md, and a .md path as itself', () => {
    expect(taskFolderOf('/work/tasks/daily')).toEqual({ folder: '/work/tasks/daily', file: '/work/tasks/daily/TASK.md' });
    expect(taskFolderOf('  /work/tasks/daily/ ')).toEqual({ folder: '/work/tasks/daily', file: '/work/tasks/daily/TASK.md' });
    expect(taskFolderOf('/work/tasks/daily/TASK.md')).toEqual({ folder: '/work/tasks/daily', file: '/work/tasks/daily/TASK.md' });
    expect(taskFolderOf('C:\\work\\daily')).toEqual({ folder: 'C:\\work\\daily', file: 'C:\\work\\daily\\TASK.md' });
  });

  it('has nothing to schedule for an empty path or a bare file name', () => {
    expect(taskFolderOf('')).toBeNull();
    expect(taskFolderOf('  / ')).toBeNull();
    expect(taskFolderOf('TASK.md')).toBeNull();
  });
});
