/**
 * One window's copy of the project list, kept level with the server's.
 *
 * Three things move it: a change made here (shown at once, then sent), a change broadcast
 * by the server, and a read of the whole list after messages may have been missed. A read
 * is as old as the moment it began, so it is adopted only when nothing else moved the list
 * since and nothing made here is still on its way; otherwise it is thrown away and read again.
 */
import { Effect } from 'effect';
import { withProjectChange, withServerList, type ProjectListChange, type ProjectListState } from '../projectList';

type Project = { readonly cwd: string; readonly starred?: boolean };

export interface ProjectListSyncDeps<P extends Project> {
  /** The window's list now, and how to replace it. */
  current: () => ProjectListState<P>;
  adopt: (next: ProjectListState<P>) => void;
  read: Effect.Effect<{ readonly projects?: ReadonlyArray<P> }, unknown>;
  send: (changes: ReadonlyArray<ProjectListChange>) => Effect.Effect<void, unknown>;
  run: (effect: Effect.Effect<void>) => void;
}

export interface ProjectListSync {
  /** Changes made in this window. */
  change: (changes: ReadonlyArray<ProjectListChange>) => void;
  /** Changes the server says were made; this window's own come back too. */
  receive: (changes: ReadonlyArray<ProjectListChange>) => void;
  /** Messages may have been missed: read the list. */
  reload: () => void;
}

export function createProjectListSync<P extends Project>({ current, adopt, read, send, run }: ProjectListSyncDeps<P>): ProjectListSync {
  // One request at a time, in the order the changes were made.
  const sends = Effect.unsafeMakeSemaphore(1);
  let revision = 0;
  let latestRead = 0;
  let sending = 0;
  /** A read is wanted, and waits for the changes on their way. */
  let owed = false;

  const receive = (changes: ReadonlyArray<ProjectListChange>) => {
    revision++;
    adopt(changes.reduce((list, change) => withProjectChange<P, ProjectListState<P>>(list, change), current()));
  };

  const reload = () => {
    if (sending > 0) { owed = true; return; }
    owed = false;
    const began = revision;
    const mine = ++latestRead;
    run(read.pipe(
      Effect.tap((data) => Effect.sync(() => {
        if (mine !== latestRead) return; // a later read answers for this one
        if (began === revision) adopt(withServerList<P, ProjectListState<P>>(current(), data.projects ?? []));
        else reload();
      })),
      Effect.catchAll(() => Effect.void),
    ));
  };

  const change = (changes: ReadonlyArray<ProjectListChange>) => {
    receive(changes);
    sending++;
    run(sends.withPermits(1)(send(changes)).pipe(
      Effect.catchAll((error) => Effect.sync(() => {
        console.error('Failed to change projects:', error);
        owed = true; // what is shown was not saved
      })),
      Effect.ensuring(Effect.sync(() => {
        sending--;
        if (owed) reload();
      })),
    ));
  };

  return { change, receive, reload };
}
