import { listGrokProjects } from '../../../effect/grokSessionLive';
import { listAgyProjects } from '../../../effect/agySessionLive';
import { listPiSessions } from '../../../effect/piSessionLive';
import { readdir } from 'fs/promises';
import * as path from 'path';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { CLAUDE_PROJECTS_DIR, COCKPIT_PROJECTS_DIR, PI_SESSIONS_DIR, GLOBAL_STATE_FILE, encodePath, normalizeCodexSessionId } from '@cockpit/shared-utils';
import { handler } from '@cockpit/effect-runtime/server';
import { isJsonObject, readJsonOr } from '@cockpit/effect-runtime/server/fs';
import { TranscriptIndex } from '@cockpit/effect-services';
import { isCodexSubagent } from '../../transcriptViews';
import { listLogicalTranscriptFiles, readLogicalTranscript } from '../../../effect/logicalTranscript';
import { transcriptExists } from '../../../effect/transcriptPresence';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface ProjectInfo {
  name: string;        // Last path component (used for sorting)
  fullPath: string;    // Full path (used for display)
  encodedPath: string; // Encoded path (used to query sessions)
  sessionCount: number;
}

interface SessionsIndex {
  version: number;
  entries: Array<{
    sessionId: string;
    projectPath: string;
  }>;
  originalPath?: string;
}

type ProjectMap = Map<string, { fullPath: string; sessionCount: number }>;

// A missing, half-written or non-object file reads as null: the caller falls back to
// the next source for the project path, as it always has.
const readJson = <T extends object>(file: string): Effect.Effect<T | null, never> =>
  readJsonOr<T | null>(file, null, isJsonObject<T>);

const listSubdirs = (root: string): Effect.Effect<string[], FSError> =>
  Effect.tryPromise({
    try: () => readdir(root, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === 'ENOENT') return [];
      throw cause;
    }),
    catch: (cause) => new FSError({ path: root, op: 'read', cause }),
  }).pipe(Effect.map((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)));

// Include a Claude session while its current file is moved aside.
const listSessionFiles = (dir: string): Effect.Effect<string[], FSError> =>
  listLogicalTranscriptFiles(dir, 'claude');

// Read the real project path from sessions-index.json
const getProjectPathFromIndex = (projectDir: string): Effect.Effect<string | null, never> =>
  readJson<SessionsIndex>(path.join(projectDir, 'sessions-index.json')).pipe(
    Effect.map((index) => {
      const first = Array.isArray(index?.entries) ? index.entries[0]?.projectPath : undefined;
      const found = index?.originalPath || first;
      return typeof found === 'string' && found ? found : null;
    })
  );

// The first cwd field among the project's transcripts, from the transcript index
const getProjectPathFromJsonl = (projectDir: string): Effect.Effect<string | null, FSError, TranscriptIndex> =>
  Effect.gen(function* () {
    for (const file of yield* listSessionFiles(projectDir)) {
      const snap = yield* readLogicalTranscript(path.join(projectDir, file), 'claude', (view) => view.projection, 'scan').pipe(
        Effect.catchAll((error) => transcriptExists(path.join(projectDir, file), 'claude').pipe(
          Effect.flatMap((exists) => exists ? Effect.fail(error) : Effect.succeed(null)),
        )),
      );
      if (snap?.cwd) return snap.cwd;
    }
    return null;
  });

// Build a lookup of encodedPath → cwd from the global state file
// This covers projects whose only sessions live in stores that carry no cwd field
// (the Built-in Agent stores) or outside the cwd-encoded layout entirely (codex)
const buildCwdLookupFromGlobalState: Effect.Effect<Map<string, string>, never> =
  readJson<{ sessions?: Array<{ cwd?: string }> }>(GLOBAL_STATE_FILE).pipe(
    Effect.map((state) => {
      const lookup = new Map<string, string>();
      for (const session of Array.isArray(state?.sessions) ? state.sessions : []) {
        if (typeof session?.cwd === 'string' && session.cwd) lookup.set(encodePath(session.cwd), session.cwd);
      }
      return lookup;
    })
  );

// Resolve the real project path from an encoded directory name using all available sources
const resolveProjectPath = (
  encodedDirName: string,
  cwdLookup: Map<string, string>,
  claudeProjectDir: string | undefined,
): Effect.Effect<string | null, FSError, TranscriptIndex> =>
  Effect.gen(function* () {
    if (claudeProjectDir) {
      // 1. Claude's sessions-index.json
      const fromIndex = yield* getProjectPathFromIndex(claudeProjectDir);
      if (fromIndex) return fromIndex;
      // 2. cwd field from Claude's jsonl files
      const fromJsonl = yield* getProjectPathFromJsonl(claudeProjectDir);
      if (fromJsonl) return fromJsonl;
    }
    // 3. Global state lookup
    return cwdLookup.get(encodedDirName) ?? null;
  });

const claudeDirIfPresent = (dirName: string, claudeDirs: Set<string>): string | undefined =>
  claudeDirs.has(dirName) ? path.join(CLAUDE_PROJECTS_DIR, dirName) : undefined;

// Read codex sessions from cockpit session.json. Codex is the only engine that needs
// this: its transcripts live outside the cwd-encoded layout, so there is no project dir
// to scan — the session.json engines map is the only record that ties one to a project.
const codexSessionIdsFromCockpitState = (encodedDirName: string): Effect.Effect<string[], never> =>
  readJson<{ sessions?: unknown; engines?: Record<string, unknown> }>(
    path.join(COCKPIT_PROJECTS_DIR, encodedDirName, 'session.json')
  ).pipe(
    Effect.map((state) => {
      if (!Array.isArray(state?.sessions) || !state.engines || typeof state.engines !== 'object') return [];
      const engines = state.engines;
      return state.sessions
        .filter((id): id is string => typeof id === 'string' && engines[id] === 'codex')
        .map(normalizeCodexSessionId);
    })
  );

export const GET = handler(() =>
  Effect.gen(function* () {
    const projects = yield* buildProjectsList;
    return new Response(JSON.stringify(projects), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  })
);

const buildProjectsList: Effect.Effect<ProjectInfo[], FSError, TranscriptIndex> = Effect.gen(function* () {
  const cwdLookup = yield* buildCwdLookupFromGlobalState;

  // Collect projects from all sources: Map<encodedPath, { fullPath, sessionCount }>
  const projectMap: ProjectMap = new Map();

  // --- Source 1: Claude projects dir ---
  const claudeDirNames = yield* listSubdirs(CLAUDE_PROJECTS_DIR);
  const claudeDirs = new Set(claudeDirNames);
  const resolved = yield* Effect.forEach(
    claudeDirNames,
    (dirName) =>
      Effect.gen(function* () {
        const claudeDir = path.join(CLAUDE_PROJECTS_DIR, dirName);
        const fullPath = yield* resolveProjectPath(dirName, cwdLookup, claudeDir);
        const count = fullPath ? (yield* listSessionFiles(claudeDir)).length : 0;
        return { dirName, fullPath, count };
      }),
    { concurrency: 8 }
  );
  for (const { dirName, fullPath, count } of resolved) {
    if (fullPath && count > 0) projectMap.set(dirName, { fullPath, sessionCount: count });
  }

  // Pi headers carry their real project cwd; no external project registration is required.
  for (const session of yield* listPiSessions().pipe(Effect.mapError((cause) => new FSError({ path: PI_SESSIONS_DIR, op: 'read', cause })))) {
    const key = encodePath(session.cwd);
    const existing = projectMap.get(key);
    if (existing) existing.sessionCount++;
    else projectMap.set(key, { fullPath: session.cwd, sessionCount: 1 });
  }

  for (const project of [...(yield* listGrokProjects), ...(yield* listAgyProjects)]) {
    const existing = projectMap.get(project.encodedPath);
    if (existing) existing.sessionCount += project.count;
    else projectMap.set(project.encodedPath, { fullPath: project.cwd, sessionCount: project.count });
  }

  // --- Source 3: Codex sessions via cockpit session.json + global Codex index ---
  const codexByProject = new Map<string, Set<string>>();
  const codexProjectPaths = new Map<string, string>();
  const cockpitDirs = yield* listSubdirs(COCKPIT_PROJECTS_DIR);
  const codexIds = yield* Effect.forEach(cockpitDirs, codexSessionIdsFromCockpitState, { concurrency: 16 });
  cockpitDirs.forEach((dirName, i) => {
    if (codexIds[i].length > 0) codexByProject.set(dirName, new Set(codexIds[i]));
  });

  const index = yield* TranscriptIndex;
  for (const session of (yield* index.codexSessions).filter((e) => !isCodexSubagent(e))) {
    const dirName = encodePath(session.cwd);
    const ids = codexByProject.get(dirName) ?? new Set<string>();
    ids.add(session.id);
    codexByProject.set(dirName, ids);
    codexProjectPaths.set(dirName, session.cwd);
  }

  for (const [dirName, ids] of codexByProject) {
    const engineCount = ids.size;
    if (engineCount === 0) continue;

    const existing = projectMap.get(dirName);
    if (existing) {
      existing.sessionCount += engineCount;
    } else {
      const fullPath =
        codexProjectPaths.get(dirName) ??
        (yield* resolveProjectPath(dirName, cwdLookup, claudeDirIfPresent(dirName, claudeDirs)));
      if (!fullPath) continue;
      projectMap.set(dirName, { fullPath, sessionCount: engineCount });
    }
  }

  // Build the final project list
  const projects: ProjectInfo[] = [];
  for (const [encodedPath, { fullPath, sessionCount }] of projectMap) {
    projects.push({
      name: path.basename(fullPath),
      fullPath,
      encodedPath,
      sessionCount,
    });
  }

  // Sort alphabetically by last path component
  projects.sort((a, b) => a.name.localeCompare(b.name));
  return projects;
});
