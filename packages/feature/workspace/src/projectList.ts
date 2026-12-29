/**
 * What can be done to the sidebar's project list, one change at a time — the same rule on
 * the server (which edits projects.json) and in every open window (which shows the change
 * at once and sends it). Nobody saves a whole list: a copy read earlier would undo what
 * another window or a `cockpit project` command did since. Browser-safe: no node imports.
 */
import { inOrder } from "@cockpit/shared-utils/listOrder"

export interface ProjectListState<P extends { readonly cwd: string }> {
  readonly projects: ReadonlyArray<P>
  readonly activeIndex: number
  readonly collapsed?: boolean
}

export type ProjectListChange =
  /** `after`: the project it goes right below, when it is new; without one it goes to the end. */
  | { readonly type: 'open'; readonly cwd: string; readonly after?: string }
  | { readonly type: 'close' | 'star' | 'unstar' | 'select'; readonly cwd: string }
  | { readonly type: 'reorder'; readonly cwds: ReadonlyArray<string> }
  | { readonly type: 'collapse'; readonly collapsed: boolean }

export function isProjectListChange(value: unknown): value is ProjectListChange {
  const c = value as { type?: unknown; cwd?: unknown; after?: unknown; cwds?: unknown; collapsed?: unknown } | null | undefined
  switch (c?.type) {
    case 'open': return typeof c.cwd === 'string' && !!c.cwd && (c.after === undefined || typeof c.after === 'string')
    case 'close': case 'star': case 'unstar': case 'select': return typeof c.cwd === 'string' && !!c.cwd
    case 'reorder': return Array.isArray(c.cwds) && c.cwds.every((cwd) => typeof cwd === 'string')
    case 'collapse': return typeof c.collapsed === 'boolean'
    default: return false
  }
}

/** Which project shows and whether the sidebar is folded are each window's own; the file keeps the last for the next window. */
export const isShared = (change: ProjectListChange): boolean => change.type !== 'select' && change.type !== 'collapse'

/** Global-state message: the list changed, by a window or a `cockpit project` command. */
export interface ProjectListMessage {
  type: 'project-list-changed'
  changes: ReadonlyArray<ProjectListChange>
}

export function isProjectListMessage(message: unknown): message is ProjectListMessage {
  const m = message as Partial<ProjectListMessage> | null | undefined
  return m?.type === 'project-list-changed' && Array.isArray(m.changes) && m.changes.every(isProjectListChange)
}

/**
 * `project` right below `after`, or at the end when `after` is not given or not in the list;
 * what is active stays active. Same object when it is already there.
 */
export function withProjectOpened<P extends { readonly cwd: string }, S extends ProjectListState<P>>(state: S, project: P, after?: string): S {
  if (state.projects.some((p) => p.cwd === project.cwd)) return state
  const above = after === undefined ? -1 : state.projects.findIndex((p) => p.cwd === after)
  const index = above < 0 ? state.projects.length : above + 1
  return {
    ...state,
    projects: [...state.projects.slice(0, index), project, ...state.projects.slice(index)],
    activeIndex: index <= state.activeIndex && state.projects.length ? state.activeIndex + 1 : state.activeIndex,
  }
}

/**
 * The list without `cwd`. The active project stays active; when it is the one
 * that left, the next takes its place (the previous, at the end). Same object
 * when it is not there.
 */
export function withProjectClosed<P extends { readonly cwd: string }, S extends ProjectListState<P>>(state: S, cwd: string): S {
  const index = state.projects.findIndex((p) => p.cwd === cwd)
  if (index < 0) return state
  const projects = state.projects.filter((_, i) => i !== index)
  const shifted = index < state.activeIndex ? state.activeIndex - 1 : state.activeIndex
  return { ...state, projects, activeIndex: Math.max(0, Math.min(shifted, projects.length - 1)) }
}

/** `cwd` starred or not. Same object when it already is, or is not in the list. */
export function withProjectStarred<P extends { readonly cwd: string; readonly starred?: boolean }, S extends ProjectListState<P>>(state: S, cwd: string, starred: boolean): S {
  if (!state.projects.some((p) => p.cwd === cwd && !!p.starred !== starred)) return state
  return { ...state, projects: state.projects.map((p) => (p.cwd === cwd ? { ...p, starred } : p)) }
}

/** `cwd` shown. Same object when it already is, or is not in the list. */
export function withProjectSelected<P extends { readonly cwd: string }, S extends ProjectListState<P>>(state: S, cwd: string): S {
  const index = state.projects.findIndex((p) => p.cwd === cwd)
  return index < 0 || index === state.activeIndex ? state : { ...state, activeIndex: index }
}

/** The list in the order of `cwds` (see inOrder); the active project stays active. */
export function withProjectsReordered<P extends { readonly cwd: string }, S extends ProjectListState<P>>(state: S, cwds: ReadonlyArray<string>): S {
  const projects = inOrder(state.projects, (p) => p.cwd, cwds)
  if (projects === state.projects) return state
  const active = state.projects[state.activeIndex]
  return { ...state, projects, activeIndex: Math.max(0, active ? projects.indexOf(active) : 0) }
}

/** One change applied to a list: what the server does to the file and a window to its copy. Same object when it changes nothing. */
export function withProjectChange<P extends { readonly cwd: string; readonly starred?: boolean }, S extends ProjectListState<P>>(state: S, change: ProjectListChange): S {
  switch (change.type) {
    case 'open': return withProjectOpened<P, S>(state, { cwd: change.cwd } as P, change.after)
    case 'close': return withProjectClosed<P, S>(state, change.cwd)
    case 'star': return withProjectStarred<P, S>(state, change.cwd, true)
    case 'unstar': return withProjectStarred<P, S>(state, change.cwd, false)
    case 'select': return withProjectSelected<P, S>(state, change.cwd)
    case 'reorder': return withProjectsReordered<P, S>(state, change.cwds)
    case 'collapse': return !!state.collapsed === change.collapsed ? state : { ...state, collapsed: change.collapsed }
  }
}

/**
 * The server's list, adopted by a window that may have missed changes while it
 * was disconnected. The window keeps the project it is showing: by path, and
 * put back when it is gone from the list.
 */
export function withServerList<P extends { readonly cwd: string }, S extends ProjectListState<P>>(state: S, projects: ReadonlyArray<P>): S {
  const active = state.projects[state.activeIndex]
  if (!active) return { ...state, projects, activeIndex: 0 }
  const index = projects.findIndex((p) => p.cwd === active.cwd)
  return index >= 0
    ? { ...state, projects, activeIndex: index }
    : { ...state, projects: [...projects, active], activeIndex: projects.length }
}
