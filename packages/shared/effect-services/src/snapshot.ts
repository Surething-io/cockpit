/**
 * SnapshotService — per-project shadow-git snapshots of AI tool calls.
 *
 * Every mutating tool call an agent performs is captured as a commit in a
 * shadow git repository (`<cockpitDir>/snapshots/<basename>-<hash12>/`,
 * GIT_DIR only — the project's own .git is never touched). Commits carry
 * structured trailers (session key / tool_use_id / tool name / declared
 * files / provider) so the chat UI can show a real on-disk diff per tool
 * call, git-history style.
 *
 * Live implementation: packages/feature/agent/src/effect/snapshotLive.ts.
 */
import { Context, Effect } from "effect"
import type { AppError, ValidationError, NotFoundError } from "@cockpit/effect-core"

// ─────────────────────────────────────────────────────────
// Data types
// ─────────────────────────────────────────────────────────

/** What triggered a snapshot: a finished tool call, or a run-start baseline. */
export interface SnapshotTrigger {
  readonly cwd: string
  /** Run-registry key at trigger time (real sessionId once revealed). */
  readonly sessionKey: string
  /** Engine name (claude / codex / kimi / ollama / deepseek). */
  readonly provider: string
  /** tool_use id — absent for baseline snapshots. */
  readonly toolId?: string
  /** Tool name (Edit / Write / Bash / ...) — absent for baseline snapshots. */
  readonly toolName?: string
  /** Files the tool declared it would touch (absolute or cwd-relative). */
  readonly toolFiles?: ReadonlyArray<string>
  /** Human-readable detail for tools that declare no files: the Bash/Task
   *  `description` field, or the raw command as a fallback. Used (sanitized
   *  + truncated) as the commit subject so the timeline entry says WHAT the
   *  call did instead of a bare `[Bash]`. */
  readonly toolDetail?: string
}

export interface SnapshotCommit {
  readonly hash: string
  readonly parent: string | null
  /** Unix epoch seconds (committer time). */
  readonly timestamp: number
  readonly subject: string
  readonly sessionKey: string | null
  readonly toolId: string | null
  readonly toolName: string | null
  /** cwd-relative files the tool declared it would touch. */
  readonly toolFiles: ReadonlyArray<string>
  readonly provider: string | null
  /** True for run-start / day-rollover baseline commits. */
  readonly baseline: boolean
  /** Did the project's HEAD move by commits this window did not make (a
   *  rebase / pull / switch / reset --hard) between the parent snapshot and
   *  this one? null when unknown: not a git project, or a snapshot (or its
   *  parent) recorded before HEAD marks existed. */
  readonly baselineShift: boolean | null
}

export type SnapshotFileStatus = "added" | "modified" | "deleted"

export interface SnapshotFileDiff {
  /** cwd-relative path. */
  readonly path: string
  readonly status: SnapshotFileStatus
  readonly binary: boolean
  /** Added/deleted line counts (numstat); 0 for binary files. */
  readonly additions: number
  readonly deletions: number
  /** Content omitted when binary or over the size cap. */
  readonly oldContent: string | null
  readonly newContent: string | null
  /** The list omitted this text; request the individual file to read it. */
  readonly contentDeferred?: boolean
  /**
   * Binary file whose extension is an image: contents stay null (bytes never
   * travel as text), but each side can be rendered as an `<img>` against
   * /api/snapshots/blob. SVG is text, so it keeps its line diff and is NOT
   * flagged here — unlike /api/git/commit-diff, which routes on extension
   * alone and loses the SVG line diff.
   */
  readonly isImage?: boolean
  /** Revision holding the "before" blob; null when the file was added. */
  readonly oldRev?: string | null
  /** Revision holding the "after" blob; null when the file was deleted. */
  readonly newRev?: string | null
}

export interface SnapshotDiff {
  readonly commit: SnapshotCommit
  readonly files: ReadonlyArray<SnapshotFileDiff>
  /** True when the commit changed more files than the response cap. */
  readonly truncated: boolean
}

/**
 * Net diff across a RANGE of snapshot commits (`base..head`) — what the whole
 * turn changed, rather than what one tool call changed.
 *
 * Deliberately not the sum of the per-commit diffs: a file edited five times
 * appears once, and a file created then deleted within the range does not
 * appear at all. That collapsing is the point of the aggregate view.
 */
export interface SnapshotRangeDiff {
  /** Resolved "before" revision; null when the range starts at the empty tree. */
  readonly base: string | null
  /** The newest commit in the range (its metadata, not its own diff). */
  readonly head: SnapshotCommit
  readonly files: ReadonlyArray<SnapshotFileDiff>
  /** True when the range changed more files than the response cap. */
  readonly truncated: boolean
}

export interface SnapshotRecordResult {
  readonly committed: boolean
  readonly hash?: string
}

/** A point to measure or undo against: the tree as it is right now. */
export interface SnapshotMarkResult {
  /** Snapshot commit holding the current tree; null when nothing exists yet. */
  readonly hash: string | null
}

export interface SnapshotRestoreResult {
  readonly base: string
  /** Mark taken right before: restoring the same files from it undoes this restore. */
  readonly before: string
  /** Files put back to their state at `base`: rewritten, or deleted because
   *  they did not exist there. */
  readonly restored: ReadonlyArray<{ readonly path: string; readonly action: "rewritten" | "deleted" }>
  /** Mark taken after the restore (null only if the tree became empty). */
  readonly head: string | null
}

// ─────────────────────────────────────────────────────────
// Service Tag
// ─────────────────────────────────────────────────────────

export interface SnapshotService {
  /** Snapshot the project after a tool call; no-op when the tree is unchanged. */
  readonly record: (
    trigger: SnapshotTrigger
  ) => Effect.Effect<SnapshotRecordResult, AppError>
  /**
   * Run-start baseline: commit any pending (external / prior) changes so the
   * next tool commit's parent is exactly the pre-tool state. Also opens the
   * day branch on first use of a day.
   */
  readonly baseline: (
    cwd: string,
    sessionKey: string,
    provider: string
  ) => Effect.Effect<SnapshotRecordResult, AppError>
  /**
   * Commits whose Cockpit-Tool-Id is in `toolIds`, oldest first, narrowed by
   * `sessionKey`.
   *
   * A tool id is unique within a session for every engine — Anthropic's
   * `toolu_…`, codex's app-server item ids, the AI SDK's `call_…` — so the pair
   * identifies exactly one tool call. This used to take a `runId` as well,
   * because codex's old `exec` transport restarted an `item_N` counter each
   * turn; that transport is gone and the extra scope excluded nothing.
   */
  readonly listByToolIds: (
    cwd: string,
    toolIds: ReadonlyArray<string>,
    sessionKey?: string
  ) => Effect.Effect<ReadonlyArray<SnapshotCommit>, AppError>
  /** Exact project paths observed in tool snapshots. Concurrent changes can belong to other sessions. */
  readonly changesForPaths: (
    cwd: string, paths: readonly string[]
  ) => Effect.Effect<ReadonlyArray<{ sessionKey: string; toolId: string; path: string }>, AppError>
  /** Diff of one snapshot commit vs its parent, optionally for one file. */
  readonly diff: (
    cwd: string,
    commitHash: string,
    file?: string
  ) => Effect.Effect<SnapshotDiff, AppError | ValidationError | NotFoundError>
  /**
   * Net file-level diff between two snapshot revisions (`base..head`).
   *
   * `base` is null for a range that starts before anything existed (the
   * oldest commit in the range is parentless), in which case the empty tree
   * is used. Callers pass the PARENT of the oldest commit they want included
   * — passing that commit itself would omit its own changes.
   */
  readonly rangeDiff: (
    cwd: string,
    base: string | null,
    head: string,
    file?: string
  ) => Effect.Effect<SnapshotRangeDiff, AppError | ValidationError | NotFoundError>
  /**
   * Raw bytes of an IMAGE blob at a snapshot revision — what makes the image
   * side of a snapshot diff renderable. The project's own repo has no such
   * objects (snapshots live in a separate GIT_DIR), so /api/git/blob cannot
   * serve these. Non-image extensions are rejected.
   */
  readonly blob: (
    cwd: string,
    rev: string,
    file: string
  ) => Effect.Effect<Uint8Array<ArrayBuffer>, AppError | ValidationError | NotFoundError>
  /**
   * Commit whatever is pending right now and return the commit that holds the
   * current tree — a point an agent can later diff against (`rangeDiff`) or
   * undo to (`restore`). Waits briefly for queued tool records so their
   * per-call diffs stay intact. Fails while the runaway guard has snapshots
   * suspended: a stale hash would make a later restore wrong.
   */
  readonly mark: (
    cwd: string,
    label: string
  ) => Effect.Effect<SnapshotMarkResult, AppError>
  /**
   * Put the working tree back to `base` for the files that changed since it
   * (optionally only `files`, cwd-relative): changed files are rewritten,
   * files created since are deleted. Untouched files — including everything
   * the snapshot never tracked (gitignored, oversize) — are left alone.
   */
  readonly restore: (
    cwd: string,
    base: string,
    files?: ReadonlyArray<string>
  ) => Effect.Effect<SnapshotRestoreResult, AppError | ValidationError | NotFoundError>
  /** Retention pass: drop day branches beyond keepDays, gc, remove dead repos. */
  readonly cleanup: Effect.Effect<void, AppError>
}

export const SnapshotService = Context.GenericTag<SnapshotService>(
  "@cockpit/SnapshotService"
)
