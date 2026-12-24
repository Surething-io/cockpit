import { isAbsolute, resolve } from 'node:path';
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { SnapshotService, type TranscriptWrite } from '@cockpit/effect-services';
import { encodePath } from '@cockpit/shared-utils/encodePath';
import { buildSessionLink } from '@cockpit/shared-utils/sessionLink';
import { defaultSessionTitle } from '../server/transcriptViews';
import { readLogicalTranscript } from './logicalTranscript';
import { listCorpusSources } from './sessionSearchLive';
import { readProjectTitles, titleFromProject, titleStore } from './sessionTitles';
import { projectWritePath } from './transcriptWrites';

type Match = TranscriptWrite & { snapshot: boolean };
const strength = (m: Match) => !m.inferred ? 3 : m.snapshot ? 2 : 1;
const time = (m: TranscriptWrite) => Date.parse(m.timestamp ?? '') || 0;
const key = (session: string, tool: string, path: string) => JSON.stringify([session, tool, path]);

/** One vote per path. A second session can change the same tree between snapshots,
 * so a snapshot can support a recorded operation but never nominate an author. */
export function matchWrites(
  cwd: string, sessionId: string, writes: readonly TranscriptWrite[], wanted: ReadonlySet<string>,
  snapshots: ReadonlySet<string>, since?: number,
) {
  const best = new Map<string, Match>();
  for (const write of writes) {
    if (since !== undefined && time(write) < since) continue;
    const path = projectWritePath(cwd, write.path);
    if (!path || !wanted.has(path)) continue;
    const match = { ...write, path, snapshot: snapshots.has(key(sessionId, write.toolId, path)) };
    const prev = best.get(path);
    if (!prev || strength(match) > strength(prev) || (strength(match) === strength(prev) && time(match) > time(prev))) {
      best.set(path, match);
    }
  }
  return [...best.values()].sort((a, b) => strength(b) - strength(a) || time(b) - time(a));
}

interface FileQuery {
  cwd?: string;
  files: string[];
  limit: number;
  offset: number;
  since?: number;
}

export const searchChangedFiles = ({ cwd: dir, files, since, limit, offset }: FileQuery) =>
  Effect.gen(function* () {
    if (!dir || !isAbsolute(dir)) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'expected an absolute project directory' }));
    const cwd = resolve(dir);
    const wanted = new Set<string>();
    if (files.length > 64) return yield* Effect.fail(new ValidationError({ field: 'changedFile', reason: 'at most 64 paths' }));
    for (const file of files) {
      const path = projectWritePath(cwd, file);
      if (!path || !file.trim() || file.includes('\0')) {
        return yield* Effect.fail(new ValidationError({ field: 'changedFile', reason: 'expected a file inside the project' }));
      }
      wanted.add(path);
    }
    const changedFiles = [...wanted];
    const encoded = encodePath(cwd);
    const service = yield* SnapshotService;
    const [sources, titles, observed] = yield* Effect.all([
      listCorpusSources, readProjectTitles(encoded),
      service.changesForPaths(cwd, changedFiles).pipe(Effect.catchAll(error =>
        Effect.logWarning('File search: snapshot verification unavailable', error).pipe(Effect.as([])))),
    ], { concurrency: 3 });
    const snapshots = new Set(observed.map(row => key(row.sessionKey, row.toolId, row.path)));
    const project = sources.filter(s => s.cwd ? resolve(s.cwd) === cwd : s.encodedDir === encoded);
    const rows = yield* Effect.forEach(project, ({ sourcePath, engine, sessionId }) =>
      readLogicalTranscript(sourcePath, engine, view => Effect.gen(function* () {
        if (since !== undefined && view.mtimeMs < since) return null;
        const snap = yield* view.projection;
        if (snap.cwd && resolve(snap.cwd) !== cwd) return null;
        const evidence = matchWrites(cwd, sessionId, snap.writes, wanted, snapshots, since);
        if (!evidence.length) return null;
        const title = titleFromProject(titles, sessionId, defaultSessionTitle(snap), titleStore(engine), cwd).title;
        const snippets = evidence.map(m => [
          m.inferred ? '[inferred]' : '[edit]', m.tool, m.path, m.timestamp, m.snapshot ? '[snapshot]' : '',
        ].filter(Boolean).join(' '));
        return {
          sessionId, engine: snap.engine ?? engine, title, cwd, link: buildSessionLink(cwd, sessionId),
          updatedAt: view.mtimeMs, matchCount: evidence.length, evidence, snippets,
          matchedTerms: evidence.map(m => m.path),
          editCount: evidence.filter(m => !m.inferred).length,
          snapshotCount: evidence.filter(m => m.snapshot).length,
          lastWrite: Math.max(...evidence.map(time)),
        };
      }), 'scan').pipe(Effect.catchAll(error =>
        Effect.logWarning('File search: skipped unreadable session', error).pipe(Effect.as(null)))),
    { concurrency: 4 });
    const hits = rows.filter(r => r !== null);
    hits.sort((a, b) => b.matchCount - a.matchCount || b.editCount - a.editCount ||
      b.snapshotCount - a.snapshotCount || b.lastWrite - a.lastWrite || a.sessionId.localeCompare(b.sessionId));
    const results = hits.slice(offset, offset + limit);
    return { changedFiles, results, total: hits.length, offset, truncated: offset + results.length < hits.length };
  }).pipe(Effect.withSpan('sessionSearch.changedFiles'));
