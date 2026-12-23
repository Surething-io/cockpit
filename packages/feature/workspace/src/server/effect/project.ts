/**
 * ProjectService — Effect wrapper over the project-list persistence layer.
 *
 * Wraps readJsonFile / writeJsonFile from `@cockpit/shared-utils` and turns any
 * fs throw into an FSError so callers get a typed failure channel.
 *
 * Layout follows the EFFECT.md §4 service template:
 * - Tag, Service interface, and Live implementation in one file.
 * - Promise-based utils wrapped via Effect.tryPromise.
 * - All errors unified under FSError (Tagged).
 */
import { Context, Effect, Layer } from "effect"
import { join } from "path"
import { COCKPIT_DIR, readJsonFileForUpdate, withFileLock, writeJsonFile } from "@cockpit/shared-utils"
import { FSError } from "@cockpit/effect-core"
import { broadcastToGlobalState } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { isShared, withProjectChange, type ProjectListChange, type ProjectListMessage } from "../../projectList"

// ─────────────────────────────────────────────────────────
// Data model — wire contract for /api/projects/route.ts.
// ─────────────────────────────────────────────────────────

export interface ProjectInfo {
  readonly cwd: string
  readonly sessionId?: string
  /** Favorited from the sidebar: the project number is painted amber, like a
   *  favorited session's. A marker only — order and behaviour are unchanged. */
  readonly starred?: boolean
}

export interface ProjectsData {
  readonly projects: ReadonlyArray<ProjectInfo>
  readonly activeIndex: number
  readonly collapsed: boolean
}

const DEFAULT_DATA: ProjectsData = {
  projects: [],
  activeIndex: 0,
  collapsed: false,
}

const PROJECTS_FILE = join(COCKPIT_DIR, "projects.json")

// ─────────────────────────────────────────────────────────
// Service Tag
// ─────────────────────────────────────────────────────────

export interface ProjectService {
  readonly read: Effect.Effect<ProjectsData, FSError>
  /**
   * Apply changes in order to the list as it is now, and tell every window about those
   * they share. Returns the ones that changed something. The only way to write the list.
   */
  readonly change: (...changes: ReadonlyArray<ProjectListChange>) => Effect.Effect<ReadonlyArray<ProjectListChange>, FSError>
}

export const ProjectService =
  Context.GenericTag<ProjectService>("@cockpit/ProjectService")

// ─────────────────────────────────────────────────────────
// Live implementation
// ─────────────────────────────────────────────────────────

/** Read, change and write the list under one lock; returns the changes that took effect. */
const update = (changes: ReadonlyArray<ProjectListChange>): Effect.Effect<ReadonlyArray<ProjectListChange>, FSError> =>
  Effect.tryPromise({
    try: () =>
      withFileLock(PROJECTS_FILE, async () => {
        const data = { ...DEFAULT_DATA, ...(await readJsonFileForUpdate<ProjectsData>(PROJECTS_FILE, DEFAULT_DATA)) }
        let next = data
        const effective = changes.filter((change) => {
          const before = next
          next = withProjectChange<ProjectInfo, ProjectsData>(next, change)
          return next !== before
        })
        if (next !== data) await writeJsonFile(PROJECTS_FILE, next)
        return effective
      }),
    catch: (cause) => new FSError({ path: PROJECTS_FILE, op: "write", cause }),
  })

export const ProjectServiceLive = Layer.succeed(
  ProjectService,
  ProjectService.of({
    read: Effect.tryPromise({
      try: () => readJsonFileForUpdate<ProjectsData>(PROJECTS_FILE, DEFAULT_DATA),
      catch: (cause) =>
        new FSError({ path: PROJECTS_FILE, op: "read", cause }),
    }),
    change: (...changes) => update(changes).pipe(Effect.tap((effective) => Effect.sync(() => {
      const shared = effective.filter(isShared)
      if (shared.length) broadcastToGlobalState({ type: "project-list-changed", changes: shared } satisfies ProjectListMessage)
    }))),
  })
)
