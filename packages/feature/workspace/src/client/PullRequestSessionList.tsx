'use client';

import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import {
  EngineBadge,
  SessionNumberBadge,
  badgeStatus,
  buildPullRequestRows,
  formatRelativeTime,
  statusLabelOf,
  type GlobalSession,
  type RecentSessionInfo,
} from '@cockpit/feature-agent';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';

const keyOf = (cwd: string, sessionId: string) => `${cwd}\n${sessionId}`;
const projectName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
const repoName = (repo: string) => repo.split('/').pop() || repo;
const titleOf = (session: RecentSessionInfo) => session.title || session.sessionId;

function openSession(session: RecentSessionInfo) {
  publishTopic(Topics.OpenProject, { cwd: session.cwd, sessionId: session.sessionId, switchToAgent: true, keepRecency: true });
}

interface PullRequestSessionListProps {
  /** Sessions that opened PRs, from the workspace's GET /api/global-state fetch. */
  pullRequestSessions: RecentSessionInfo[];
  /** Live feed — overlaid so status, title and bot keep moving between fetches. */
  liveSessions: GlobalSession[];
  numbers: Record<string, string>;
  currentCwd?: string;
  activeSessionId?: string;
  collapsed: boolean;
}

/**
 * The PR scope of the session column: one row per pull request the retained
 * sessions opened, newest first — the recent-sessions board's PR tab, grouped
 * by the same buildPullRequestRows, in the session rows' layout: engine, PR
 * title, when it was opened, the opener's "project.session" coordinate, then
 * `repo#number · project`. A click opens the session that opened it; ↗ opens
 * the PR itself.
 */
export const PullRequestSessionList = memo(function PullRequestSessionList({
  pullRequestSessions, liveSessions, numbers, currentCwd, activeSessionId, collapsed,
}: PullRequestSessionListProps) {
  const { t } = useTranslation();
  const rows = useMemo(() => {
    const live = new Map(liveSessions.map((s) => [keyOf(s.cwd, s.sessionId), s]));
    const merged = pullRequestSessions.map((s) => {
      const l = live.get(keyOf(s.cwd, s.sessionId));
      return l ? { ...s, ...l, pullRequests: s.pullRequests } : s;
    });
    return buildPullRequestRows(merged, titleOf);
  }, [pullRequestSessions, liveSessions]);

  if (rows.length === 0) {
    return collapsed ? null : (
      <div className="px-2 py-6 text-center text-xs text-muted-foreground">
        <div>{t('sessions.noPullRequests')}</div>
        <div className="mt-1 text-muted-foreground/70">{t('sessions.noPullRequestsHint')}</div>
      </div>
    );
  }

  return (
    <>
      {rows.map((row) => {
        const opener = row.links[0].session;
        const coordinate = numbers[keyOf(opener.cwd, opener.sessionId)];
        const status = badgeStatus(opener.status);
        const statusLabel = statusLabelOf(t, opener.status);
        const isActive = opener.cwd === currentCwd && opener.sessionId === activeSessionId;
        const reference = `${repoName(row.repo)}#${row.number}`;
        if (collapsed) {
          const label = `${reference} · ${row.title}`;
          return (
            <button
              key={row.url}
              type="button"
              onClick={() => openSession(opener)}
              data-tooltip={label}
              aria-label={label}
              aria-current={isActive ? 'true' : undefined}
              data-active={isActive || undefined}
              className={`flex w-full items-center justify-center py-1.5 rounded-md transition-colors ${isActive ? 'bg-brand/10' : 'hover:bg-hover'}`}
            >
              <SessionNumberBadge
                sessionNumber={coordinate?.split('.')[1] ?? '·'}
                status={status}
                statusLabel={statusLabel}
                bot={opener.bot}
              />
            </button>
          );
        }
        return (
          <div
            key={row.url}
            role="button"
            tabIndex={0}
            data-active={isActive || undefined}
            onClick={() => openSession(opener)}
            onKeyDown={(e) => { if (e.key === 'Enter') openSession(opener); }}
            className={`group rounded-md px-2 py-1.5 cursor-pointer transition-colors ${isActive ? 'bg-brand/10' : 'hover:bg-hover'}`}
          >
            <div className="flex items-center gap-1.5">
              <EngineBadge engine={opener.engine} />
              <span className="flex-1 min-w-0 truncate text-sm text-foreground" data-tooltip={row.title}>{row.title}</span>
              <span className="text-[10px] text-muted-foreground flex-shrink-0">
                {formatRelativeTime(t, row.createdAt)}
              </span>
              <SessionNumberBadge
                coordinate={coordinate}
                sessionNumber={coordinate ? undefined : '·'}
                status={status}
                statusLabel={statusLabel}
                bot={opener.bot}
              />
            </div>
            <div className="flex items-center gap-1 mt-0.5 pl-[22px] text-xs text-muted-foreground min-w-0">
              <span className="truncate" data-tooltip={row.url}>
                <span className="text-foreground/80">{reference}</span>
                {' · '}
                <span className={opener.cwd === currentCwd ? 'text-brand/80' : 'text-muted-foreground/70'}>{projectName(opener.cwd)}</span>
                {row.links.length > 1 && <> · {t('sessions.pullRequestSessions', { count: row.links.length })}</>}
              </span>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); window.open(row.url, '_blank', 'noopener,noreferrer'); }}
                className="ml-auto flex-shrink-0 hidden group-hover:flex touch:flex group-focus-within:flex h-4 w-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                data-tooltip={t('sessions.openPullRequest')}
                aria-label={t('sessions.openPullRequest')}
              >
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
});
