import {
  buildPullRequestRows,
  getTaskSummary,
  matchesPullRequestQuery,
  parsePullRequestQuery,
  type GlobalSession,
  type PullRequestRow,
  type RecentSessionInfo,
  type ScheduledTask,
} from '@cockpit/feature-agent';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

/**
 * Filtering for the session column's cross-project lists. Pure, so the match
 * rules are pinned by tests rather than by reading JSX.
 *
 * Only fields the live snapshot carries are searched — the full-text corpus
 * (`searchText`) needs the heavy GET /api/global-state, which is what the
 * recent-sessions board is for.
 */

export type TitleOf = (session: { cwd: string; sessionId: string; title?: string; titleRevision?: number }) => string;

const projectNameOf = (cwd: string) => pathBaseName(cwd);

/** Global scope: effective title, last user message, project name or path. */
export function filterSessions(sessions: readonly GlobalSession[], keyword: string, titleOf: TitleOf): GlobalSession[] {
  const k = keyword.trim().toLowerCase();
  if (!k) return [...sessions];
  return sessions.filter((s) =>
    titleOf(s).toLowerCase().includes(k)
    || (s.lastUserMessage?.toLowerCase().includes(k) ?? false)
    || s.cwd.toLowerCase().includes(k)
    || projectNameOf(s.cwd).toLowerCase().includes(k),
  );
}

/** PR rows for the column: fetched PR sessions with live status / title / bot overlaid. */
export function buildColumnPullRequestRows(
  pullRequestSessions: readonly RecentSessionInfo[],
  liveSessions: readonly GlobalSession[],
  titleOf: TitleOf,
): PullRequestRow[] {
  const live = new Map(liveSessions.map((s) => [`${s.cwd}\n${s.sessionId}`, s]));
  const merged = pullRequestSessions.map((s) => {
    const l = live.get(`${s.cwd}\n${s.sessionId}`);
    return l ? { ...s, ...l, pullRequests: s.pullRequests } : s;
  });
  return buildPullRequestRows(merged, titleOf);
}

/**
 * PR scope, same rules as the board's PR tab: `#123`, `repo#123`,
 * `owner/repo#123` or a PR URL match by number (and repo); anything else
 * matches the PR title, repo, the opener's project, or a linked session title.
 */
export function filterPullRequestRows(rows: readonly PullRequestRow[], keyword: string, titleOf: TitleOf): PullRequestRow[] {
  const k = keyword.trim().toLowerCase();
  if (!k) return [...rows];
  const query = parsePullRequestQuery(keyword);
  if (query) return rows.filter((row) => matchesPullRequestQuery(row, query));
  return rows.filter((row) =>
    row.title.toLowerCase().includes(k)
    || row.repo.toLowerCase().includes(k)
    || projectNameOf(row.links[0].session.cwd).toLowerCase().includes(k)
    || row.links.some((l) => titleOf(l.session).toLowerCase().includes(k)),
  );
}

/** Task scope: the instruction as dispatched, its task file, project name or path. */
export function filterTasks(tasks: readonly ScheduledTask[], keyword: string): ScheduledTask[] {
  const k = keyword.trim().toLowerCase();
  if (!k) return [...tasks];
  return tasks.filter((task) =>
    getTaskSummary(task).toLowerCase().includes(k)
    || (task.taskFile?.toLowerCase().includes(k) ?? false)
    || task.cwd.toLowerCase().includes(k)
    || projectNameOf(task.cwd).toLowerCase().includes(k),
  );
}
