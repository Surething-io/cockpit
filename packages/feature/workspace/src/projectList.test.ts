import { describe, expect, it } from 'vitest';
import { isProjectListMessage, withProjectChange, withProjectClosed, withProjectOpened, withServerList, type ProjectListChange } from './projectList';

const state = (names: string, active: number) => ({ projects: [...names].map((cwd) => ({ cwd })), activeIndex: active });
const shape = (s: ReturnType<typeof state>) => [s.projects.map((p) => p.cwd).join(''), s.activeIndex];

describe('project list', () => {
  it('opening adds at the end and keeps the active project; twice is a no-op', () => {
    const s = state('abc', 1);
    expect(shape(withProjectOpened(s, { cwd: 'd' }))).toEqual(['abcd', 1]);
    expect(withProjectOpened(s, { cwd: 'b' })).toBe(s);
  });

  it('opening below a project puts it right there, and keeps the active project active', () => {
    for (const active of [0, 1, 2]) {
      const s = state('abc', active);
      for (const [after, order] of [['a', 'adbc'], ['b', 'abdc'], ['c', 'abcd'], ['x', 'abcd']]) {
        const next = withProjectChange(s, { type: 'open', cwd: 'd', after });
        expect(shape(next)).toEqual([order, order.indexOf('abc'[active])]);
      }
      expect(withProjectChange(s, { type: 'open', cwd: 'c', after: 'a' })).toBe(s);
    }
    expect(shape(withProjectChange(state('', 0), { type: 'open', cwd: 'd' }))).toEqual(['d', 0]);
  });

  it('closing keeps the active project active, whichever one leaves', () => {
    for (const active of [0, 1, 2]) {
      for (const gone of ['a', 'b', 'c']) {
        const s = state('abc', active);
        const next = withProjectClosed(s, gone);
        const was = s.projects[active].cwd;
        if (was !== gone) expect(next.projects[next.activeIndex].cwd).toBe(was);
        else expect(next.projects[next.activeIndex]).toBeDefined();
      }
    }
    expect(shape(withProjectClosed(state('a', 0), 'a'))).toEqual(['', 0]);
    const s = state('abc', 1);
    expect(withProjectClosed(s, 'x')).toBe(s);
  });

  it('starring marks one project and nothing else; what is already so is a no-op', () => {
    const s = state('abc', 1);
    const starred = withProjectChange(s, { type: 'star', cwd: 'b' });
    expect(starred).toEqual({ projects: [{ cwd: 'a' }, { cwd: 'b', starred: true }, { cwd: 'c' }], activeIndex: 1 });
    expect(withProjectChange(starred, { type: 'star', cwd: 'b' })).toBe(starred);
    expect(withProjectChange(starred, { type: 'unstar', cwd: 'b' }).projects[1]).toEqual({ cwd: 'b', starred: false });
    expect(withProjectChange(s, { type: 'unstar', cwd: 'b' })).toBe(s);
    expect(withProjectChange(s, { type: 'star', cwd: 'x' })).toBe(s);
  });

  it('a reconnected window adopts the server list without leaving its project', () => {
    expect(shape(withServerList(state('abc', 1), state('cbd', 0).projects))).toEqual(['cbd', 1]);
    expect(shape(withServerList(state('abc', 1), state('cd', 0).projects))).toEqual(['cdb', 2]);
    expect(shape(withServerList(state('', 0), state('cd', 0).projects))).toEqual(['cd', 0]);
  });

  it('selecting and reordering keep every project, and the active one active', () => {
    const s = state('abcd', 1);
    expect(shape(withProjectChange(s, { type: 'select', cwd: 'd' }))).toEqual(['abcd', 3]);
    expect(withProjectChange(s, { type: 'select', cwd: 'x' })).toBe(s);
    expect(shape(withProjectChange(s, { type: 'reorder', cwds: ['d', 'b', 'a', 'c'] }))).toEqual(['dbac', 1]);
    // An order read before `d` was opened and `x` was closed.
    expect(shape(withProjectChange(s, { type: 'reorder', cwds: ['c', 'x', 'b', 'a'] }))).toEqual(['cbad', 1]);
    expect(withProjectChange(s, { type: 'reorder', cwds: ['a', 'b'] })).toBe(s);
    expect(withProjectChange(s, { type: 'collapse', collapsed: false })).toBe(s);
    expect(withProjectChange(s, { type: 'collapse', collapsed: true })).toEqual({ ...s, collapsed: true });
  });

  it('two windows and the server end up with the same projects and stars, whatever each changed', () => {
    const changes: ProjectListChange[] = [
      { type: 'open', cwd: 'x' }, { type: 'open', cwd: 'y', after: 'a' }, { type: 'close', cwd: 'a' }, { type: 'star', cwd: 'b' }, { type: 'unstar', cwd: 'b' }, { type: 'reorder', cwds: ['c', 'b', 'a'] },
    ];
    const list = (s: ReturnType<typeof state>) => s.projects.map((p) => p.cwd + ('starred' in p && p.starred ? '*' : '')).join(' ');
    for (const one of changes) for (const two of changes) {
      let [server, w1, w2] = [state('abc', 0), state('abc', 0), state('abc', 2)];
      // Each shows its own change at once; the server's messages then reach both in its order.
      w1 = withProjectChange(w1, one);
      w2 = withProjectChange(w2, two);
      for (const change of [one, two]) {
        const next = withProjectChange(server, change);
        if (next === server) continue;
        server = next;
        w1 = withProjectChange(w1, change);
        w2 = withProjectChange(w2, change);
      }
      const at = JSON.stringify([one, two]);
      expect(list(w1).split(' ').sort(), at).toEqual(list(server).split(' ').sort());
      expect(list(w2).split(' ').sort(), at).toEqual(list(server).split(' ').sort());
    }
  });

  it('recognises only its own message', () => {
    const message = (...changes: unknown[]) => ({ type: 'project-list-changed', changes });
    expect(isProjectListMessage(message({ type: 'open', cwd: '/a' }, { type: 'reorder', cwds: ['/a'] }))).toBe(true);
    for (const m of [null, {}, message({ type: 'rename', cwd: '/a' }), { type: 'project-state-changed', cwd: '/a' }, message({ type: 'open' }), message({ type: 'open', cwd: '/a', after: 1 }), { type: 'project-list-changed' }]) expect(isProjectListMessage(m)).toBe(false);
  });
});
