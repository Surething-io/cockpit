import { describe, expect, it } from 'vitest';
import { Deferred, Effect } from 'effect';
import type { ProjectListChange, ProjectListState } from '../projectList';
import { createProjectListSync } from './projectListSync';

type P = { cwd: string; starred?: boolean };
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A window showing `cwds`, whose reads and sends finish when the test says so. */
function windowWith(...cwds: string[]) {
  let list: ProjectListState<P> = { projects: cwds.map((cwd) => ({ cwd })), activeIndex: 0 };
  const reads: Array<(...now: string[]) => Promise<void>> = [];
  const sends: Array<{ changes: ReadonlyArray<ProjectListChange>; done: (ok?: boolean) => Promise<void> }> = [];
  const pending = <A>(offer: (d: Deferred.Deferred<A, Error>) => void) =>
    Effect.gen(function* () { const d = yield* Deferred.make<A, Error>(); offer(d); return yield* Deferred.await(d); });
  const sync = createProjectListSync<P>({
    current: () => list,
    adopt: (next) => { list = next; },
    read: pending<{ projects: P[] }>((d) => reads.push(async (...now) => { Effect.runSync(Deferred.succeed(d, { projects: now.map((cwd) => ({ cwd })) })); await settle(); })),
    send: (changes) => pending<void>((d) => sends.push({ changes, done: async (ok = true) => { Effect.runSync(ok ? Deferred.succeed(d, undefined) : Deferred.fail(d, new Error('no'))); await settle(); } })),
    run: (effect) => { Effect.runFork(effect); },
  });
  return { sync, reads, sends, shown: () => list.projects.map((p) => p.cwd), active: () => list.projects[list.activeIndex]?.cwd };
}

describe('a window\'s project list', () => {
  it('adopts what it reads', async () => {
    const w = windowWith('/a');
    w.sync.reload(); await settle();
    await w.reads[0]('/a', '/b');
    expect(w.shown()).toEqual(['/a', '/b']);
    expect(w.reads).toHaveLength(1);
  });

  it('a change announced during a read is not undone by it: the list is read again', async () => {
    const w = windowWith('/a', '/b');
    w.sync.reload(); await settle();
    w.sync.receive([{ type: 'close', cwd: '/b' }]);
    await w.reads[0]('/a', '/b');
    expect(w.shown()).toEqual(['/a']);
    expect(w.reads).toHaveLength(2);
    await w.reads[1]('/a', '/c');
    expect(w.shown()).toEqual(['/a', '/c']);
  });

  it('nor is one made here, which is sent before the list is read again', async () => {
    const w = windowWith('/a');
    w.sync.reload(); await settle();
    w.sync.change([{ type: 'open', cwd: '/n' }, { type: 'select', cwd: '/n' }]); await settle();
    await w.reads[0]('/a');
    expect([w.shown(), w.active()]).toEqual([['/a', '/n'], '/n']);
    expect(w.reads).toHaveLength(1);
    await w.sends[0].done();
    await w.reads[1]('/a', '/n', '/x');
    expect([w.shown(), w.active()]).toEqual([['/a', '/n', '/x'], '/n']);
  });

  it('sends one at a time, in order, and reads once after a failure', async () => {
    const w = windowWith('/a');
    w.sync.change([{ type: 'open', cwd: '/b' }]);
    w.sync.change([{ type: 'star', cwd: '/b' }]); await settle();
    expect(w.sends.map((s) => s.changes[0].type)).toEqual(['open']);
    await w.sends[0].done(false);
    expect(w.sends.map((s) => s.changes[0].type)).toEqual(['open', 'star']);
    expect(w.reads).toHaveLength(0);
    await w.sends[1].done();
    expect(w.reads).toHaveLength(1);
    await w.reads[0]('/a');
    expect(w.shown()).toEqual(['/a']);
  });

  it('only the latest of two reads counts', async () => {
    const w = windowWith('/a');
    w.sync.reload(); w.sync.reload(); await settle();
    await w.reads[1]('/a', '/new');
    await w.reads[0]('/a');
    expect(w.shown()).toEqual(['/a', '/new']);
  });
});
