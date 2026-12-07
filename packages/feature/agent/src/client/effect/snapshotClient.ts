/**
 * Client-side snapshot IO — Effect wrappers for /api/snapshots[/diff].
 *
 * Used by DiffViewerModal to resolve a message's real on-disk changes from
 * the shadow-git tool-call snapshots (replacing the old approach of
 * reconstructing diffs from Edit/Write tool parameters).
 */
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"
import { createBatchLoader } from "./batchLoader"

// ─────────────────────────────────────────────────────────
// Response shapes (mirror @cockpit/effect-services snapshot types)
// ─────────────────────────────────────────────────────────

export interface SnapshotCommitDto {
  hash: string
  parent: string | null
  timestamp: number
  subject: string
  sessionKey: string | null
  toolId: string | null
  toolName: string | null
  toolFiles: string[]
  provider: string | null
  baseline: boolean
  /** Observed server-side from the project's HEAD; null = unknown (non-git
   *  project, older snapshot) — fall back to reading the call's command.
   *  Optional: absent on servers that predate the field. */
  baselineShift?: boolean | null
}

export interface SnapshotFileDiffDto {
  path: string
  status: "added" | "modified" | "deleted"
  binary: boolean
  additions?: number
  deletions?: number
  oldContent: string | null
  newContent: string | null
  contentDeferred?: boolean
  /** Binary image: contents are null, but each side has a blob to render. */
  isImage?: boolean
  /** Revision holding the "before" blob; null when the file was added. */
  oldRev?: string | null
  /** Revision holding the "after" blob; null when the file was deleted. */
  newRev?: string | null
}

export interface SnapshotDiffDto {
  commit: SnapshotCommitDto
  files: SnapshotFileDiffDto[]
  truncated?: boolean
}

/** Net diff across a range of commits (`base..head`) — the aggregate view. */
export interface SnapshotRangeDiffDto {
  base: string | null
  head: SnapshotCommitDto
  files: SnapshotFileDiffDto[]
  truncated?: boolean
}

// ─────────────────────────────────────────────────────────
// HTTP primitives (local copy — same pattern as agentClient.ts)
// ─────────────────────────────────────────────────────────

const httpJson = <A>(url: string): Effect.Effect<A, AppError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(url, { signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as A
    },
    catch: (cause) => new AppError({ message: `GET ${url} failed`, cause }),
  })

// ─────────────────────────────────────────────────────────
// Wrappers
// ─────────────────────────────────────────────────────────

export const loadSnapshotsByToolIds = (
  cwd: string,
  toolIds: ReadonlyArray<string>,
  sessionKey?: string,
  /** The dispatch the message belongs to. Without it, an engine whose tool
   *  ids restart every turn (codex `item_N`) matches earlier turns too. */
): Effect.Effect<SnapshotCommitDto[], AppError> =>
  httpJson<{ commits: SnapshotCommitDto[] }>(
    `/api/snapshots?cwd=${encodeURIComponent(cwd)}&toolIds=${encodeURIComponent(toolIds.join(","))}${
      sessionKey ? `&sessionKey=${encodeURIComponent(sessionKey)}` : ""
    }`
  ).pipe(Effect.map((r) => r.commits ?? []))

/**
 * Snapshot commits for a message's tool calls, batched across messages.
 *
 * Every visible message bubble with tool calls asks whether it changed files
 * (useMessageSnapshotChanges). One request per bubble was the N+1 that filled
 * a phone's connections when a session opened; lookups issued together are now
 * one request per (cwd, dispatch) — see batchLoader.ts. Commits carry their
 * `toolId`, which is how each bubble gets back exactly its own.
 */
const snapshotReads = createBatchLoader<{ cwd: string; sessionKey?: string; toolId: string }, SnapshotCommitDto[]>({
  group: (key) => `${key.cwd}\0${key.sessionKey ?? ''}`,
  id: (key) => key.toolId,
  // toolIds travel in the query string; keep the URL well under common limits.
  maxBatch: 80,
  load: (keys) => loadSnapshotsByToolIds(keys[0].cwd, keys.map((key) => key.toolId), keys[0].sessionKey).pipe(
    Effect.map((commits) => {
      const byTool = new Map<string, SnapshotCommitDto[]>();
      for (const commit of commits) {
        if (!commit.toolId) continue;
        byTool.set(commit.toolId, [...(byTool.get(commit.toolId) ?? []), commit]);
      }
      return byTool;
    }),
  ),
});

export const loadSnapshotsForMessage = (
  cwd: string,
  toolIds: ReadonlyArray<string>,
  sessionKey?: string,
): Effect.Effect<SnapshotCommitDto[], AppError> =>
  Effect.forEach(toolIds, (toolId) => snapshotReads({ cwd, sessionKey, toolId }), { concurrency: 'unbounded' }).pipe(
    Effect.map((perTool) => perTool.flatMap((commits) => commits ?? [])),
  )

export const loadSnapshotDiff = (
  cwd: string,
  commit: string,
  file?: string
): Effect.Effect<SnapshotDiffDto, AppError> =>
  httpJson<SnapshotDiffDto>(
    `/api/snapshots/diff?cwd=${encodeURIComponent(cwd)}&commit=${encodeURIComponent(commit)}${
      file === undefined ? "" : `&file=${encodeURIComponent(file)}`
    }`
  )

/** List a message's snapshot commits, then materialize each commit's diff. */
export const loadSnapshotDiffsForToolIds = (
  cwd: string,
  toolIds: ReadonlyArray<string>,
  sessionKey?: string,
): Effect.Effect<SnapshotDiffDto[], AppError> =>
  loadSnapshotsByToolIds(cwd, toolIds, sessionKey).pipe(
    Effect.flatMap((commits) =>
      Effect.all(
        commits.map((c) => loadSnapshotDiff(cwd, c.hash)),
        { concurrency: 4 }
      )
    )
  )

/**
 * Net diff between two snapshot revisions.
 *
 * `base` must be the PARENT of the oldest commit to include — passing that
 * commit itself would drop its own changes from the aggregate.
 */
export const loadSnapshotRangeDiff = (
  cwd: string,
  base: string | null,
  head: string,
  file?: string
): Effect.Effect<SnapshotRangeDiffDto, AppError> =>
  httpJson<SnapshotRangeDiffDto>(
    `/api/snapshots/range-diff?cwd=${encodeURIComponent(cwd)}&head=${encodeURIComponent(head)}${
      base ? `&base=${encodeURIComponent(base)}` : ""
    }${file === undefined ? "" : `&file=${encodeURIComponent(file)}`}`
  )
