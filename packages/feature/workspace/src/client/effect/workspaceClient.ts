/**
 * Client-side workspace IO — Effect wrappers
 *
 * Wraps the ~20 fetch call sites across 7 workspace-domain UI components
 * (SettingsModal / TabManager / TabManagerTopBar / NoteModal / SessionBrowser /
 * EmptyState / I18nProvider).
 *
 * Complements stateClient / projectClient:
 *   - projectClient — `/api/projects` GET/POST
 *   - stateClient — project-state / global-state / scheduled-tasks
 *   - workspaceClient (this file) — settings / version / note / sessions /
 *     project-settings / fs-dirs / open-vscode / open-cursor / git-worktree
 */
import { Effect } from "effect"
import { AppError, forgetInFlight, shareInFlight } from "@cockpit/effect-core"

// ─────────────────────────────────────────────────────────
// HTTP primitives
// ─────────────────────────────────────────────────────────

const httpJson = <A>(
  url: string,
  init?: RequestInit
): Effect.Effect<A, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(url, init)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as A
    },
    catch: (cause) =>
      new AppError({
        message: `${init?.method ?? "GET"} ${url} failed`,
        cause,
      }),
  })

const httpPostJson = <A>(
  url: string,
  body: unknown
): Effect.Effect<A, AppError> =>
  httpJson<A>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

// ─────────────────────────────────────────────────────────
// /api/settings
// ─────────────────────────────────────────────────────────

export interface SettingsResponse {
  language?: string
  /** Absent means on. Read server-side by feature-agent's codexSuggestion.ts. */
  codexPromptSuggestions?: boolean
  [key: string]: unknown
}

export const loadSettings = (): Effect.Effect<SettingsResponse, AppError> =>
  shareInFlight("/api/settings", httpJson<SettingsResponse>("/api/settings"))

/** Backend uses PUT for merge-update, not POST. */
export const saveSettings = (
  body: Record<string, unknown>
): Effect.Effect<unknown, AppError> =>
  httpJson("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).pipe(Effect.ensuring(Effect.sync(() => forgetInFlight("/api/settings"))))

// ─────────────────────────────────────────────────────────
// /api/mobile-link
// ─────────────────────────────────────────────────────────

/** The server's access token for the phone QR code; null when token mode is off. */
export const loadMobileLinkToken = (): Effect.Effect<string | null, AppError> =>
  httpJson<{ token: string | null }>("/api/mobile-link", { cache: "no-store" }).pipe(
    Effect.map((res) => res.token ?? null)
  )

/** QR code for `text` as an SVG string; the encoder is loaded on first use. */
export const renderQrSvg = (text: string): Effect.Effect<string, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const QRCode = await import("qrcode")
      return QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" })
    },
    catch: (cause) => new AppError({ message: "QR code generation failed", cause }),
  })

// ─────────────────────────────────────────────────────────
// /api/health, /api/version & /api/extension/version
// ─────────────────────────────────────────────────────────

export interface ServerIdentity {
  buildId?: string | null
  serverId?: string | null
}

export const loadServerIdentity = (): Effect.Effect<ServerIdentity, AppError> =>
  httpJson("/api/health", { cache: "no-store", signal: AbortSignal.timeout(3000) })

export const loadCockpitVersion = (): Effect.Effect<
  {
    version?: string
    /** Versions of the CLIs bundled with this Cockpit. null when not resolvable. */
    agents?: { claude: string | null; codex: string | null }
  },
  AppError
> => httpJson("/api/version")

export const loadExtensionVersion = (): Effect.Effect<
  { version?: string; installed?: boolean; path?: string },
  AppError
> => httpJson("/api/extension/version")

/** A browser whose OpenCockpit Bridge extension is connected to this server. */
export interface BridgeExtensionInfo {
  id: string
  browser: string | null
  version: string | null
  connectedAt: number
}

const postJson = <A>(url: string): Effect.Effect<A, AppError> =>
  httpJson<A>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })

export const loadBridgeExtensions = (): Effect.Effect<BridgeExtensionInfo[], AppError> =>
  postJson<{ ok: boolean; data?: BridgeExtensionInfo[] }>("/api/browser/extensions").pipe(
    Effect.map((r) => r.data ?? [])
  )

export const reloadBridgeExtensions = (): Effect.Effect<{ ok: boolean }, AppError> =>
  postJson("/api/browser/extension_reload")

// ─────────────────────────────────────────────────────────
// /api/note
// ─────────────────────────────────────────────────────────

export interface NoteResponse {
  content?: string
  /** File mtime (ms) at load — the optimistic-concurrency token for saves. */
  mtime?: number
}

/**
 * Result of a save attempt. A `conflict` means the note changed on disk since
 * `baseMtime` (another tab / external editor); it carries the latest content
 * so the caller can reload instead of clobbering.
 */
export type SaveNoteResult =
  | { conflict: false; mtime?: number }
  | { conflict: true; content: string; mtime?: number }

/**
 * Global note uses `/api/note`; project note uses `/api/note?cwd=...`.
 */
const noteUrl = (cwd?: string | null) =>
  cwd ? `/api/note?cwd=${encodeURIComponent(cwd)}` : "/api/note"

export const loadNote = (
  cwd?: string | null
): Effect.Effect<NoteResponse, AppError> => httpJson(noteUrl(cwd))

/** One row of /api/note/list (server/api/noteList.ts). */
export interface NoteListEntry {
  /** null = the global note. */
  cwd: string | null
  /** False when `cwd` is the server's best-effort decode of a data dir name. */
  exact: boolean
  mtime: number
  firstLine: string
  /** Whole note, lowercased. */
  searchText: string
}

/** Every non-empty note (global + per project), for the notes board. */
export const loadNoteList = (): Effect.Effect<NoteListEntry[], AppError> =>
  httpJson<{ notes?: NoteListEntry[] }>("/api/note/list").pipe(
    Effect.map((r) => r.notes ?? [])
  )

/**
 * Saves the note with an optimistic-concurrency check. Unlike the generic
 * `httpPostJson` helper, a 409 here is a normal outcome (a detected conflict),
 * not a transport failure — so it is surfaced as a `SaveNoteResult` value
 * rather than an `AppError`. Genuine network/HTTP failures still fail the
 * Effect.
 */
export const saveNote = (
  cwd: string | null | undefined,
  content: string,
  baseMtime?: number
): Effect.Effect<SaveNoteResult, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const url = noteUrl(cwd)
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, baseMtime }),
      })
      if (res.status === 409) {
        const data = (await res.json()) as {
          content?: string
          mtime?: number
        }
        return {
          conflict: true as const,
          content: data.content ?? "",
          mtime: data.mtime,
        }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as { mtime?: number }
      return { conflict: false as const, mtime: data.mtime }
    },
    catch: (cause) =>
      new AppError({ message: `POST ${noteUrl(cwd)} failed`, cause }),
  })

// ─────────────────────────────────────────────────────────
// /api/sessions/projects
// ─────────────────────────────────────────────────────────

/**
 * The sessions/projects backend returns Array<ProjectInfo> directly (not wrapped in `{projects:[]}`).
 */
export const loadSessionProjects = <T = unknown>(): Effect.Effect<
  ReadonlyArray<T>,
  AppError
> => httpJson("/api/sessions/projects")

/**
 * Fetch sessions by encoded project path — backend likewise returns Array<SessionInfo> directly.
 */
export const loadSessionsByProject = <T = unknown>(
  encodedPath: string
): Effect.Effect<ReadonlyArray<T>, AppError> =>
  httpJson(`/api/sessions/projects/${encodeURIComponent(encodedPath)}`)

// ─────────────────────────────────────────────────────────
// /api/project-settings
// ─────────────────────────────────────────────────────────

export interface ProjectSettings {
  [key: string]: unknown
}

export const loadProjectSettings = (
  cwd: string
): Effect.Effect<ProjectSettings, AppError> =>
  httpJson(`/api/project-settings?cwd=${encodeURIComponent(cwd)}`)

export const saveProjectSettings = (
  body: Record<string, unknown>
): Effect.Effect<unknown, AppError> =>
  httpPostJson("/api/project-settings", body)

// ─────────────────────────────────────────────────────────
// /api/fs/dirs
// ─────────────────────────────────────────────────────────

export interface DirEntry {
  name: string
  path: string
  hidden: boolean
  git: boolean
}

/** Mirrors the server's DirListing; paths arrive pre-split, never split here. */
export interface DirListing {
  path: string
  parent: string | null
  home: string
  sep: string
  segments: { name: string; path: string }[]
  roots: string[]
  dirs: DirEntry[]
  error?: "notFound" | "notDirectory" | "denied"
}

/** `path` may be "", "~/x", relative (to home) or absolute. */
export const listDirs = (path: string): Effect.Effect<DirListing, AppError> =>
  httpJson(`/api/fs/dirs?path=${encodeURIComponent(path)}`)

// ─────────────────────────────────────────────────────────
// /api/open-vscode & /api/open-cursor (fire-and-forget)
// ─────────────────────────────────────────────────────────

export const openInVscode = (
  cwd: string
): Effect.Effect<unknown, AppError> =>
  httpPostJson("/api/open-vscode", { cwd })

export const openInCursor = (
  cwd: string
): Effect.Effect<unknown, AppError> =>
  httpPostJson("/api/open-cursor", { cwd })

// ─────────────────────────────────────────────────────────
// /api/git/worktree (GET list + POST create)
// ─────────────────────────────────────────────────────────

export interface WorktreeResponse {
  worktrees?: ReadonlyArray<unknown>
  [key: string]: unknown
}

export const loadGitWorktrees = (
  cwd: string
): Effect.Effect<WorktreeResponse, AppError> =>
  httpJson(`/api/git/worktree?cwd=${encodeURIComponent(cwd)}`)

export const createGitWorktree = (
  body: Record<string, unknown>
): Effect.Effect<unknown, AppError> =>
  httpPostJson("/api/git/worktree", body)
