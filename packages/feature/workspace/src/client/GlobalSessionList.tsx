'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { SessionTitle, EngineBadge, SessionNumberBadge, badgeStatus, formatRelativeTime, statusLabelOf, type GlobalSession } from '@cockpit/feature-agent';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

function projectName(cwd: string): string {
  return pathBaseName(cwd);
}

/** Open a session wherever it lives: the workspace switches project + tab. */
function openSession(session: GlobalSession) {
  publishTopic(Topics.OpenProject, { cwd: session.cwd, sessionId: session.sessionId, switchToAgent: true, keepRecency: true });
}

interface GlobalSessionListProps {
  sessions: GlobalSession[];
  /** "project.session" per open tab, keyed `${cwd}\n${sessionId}` (relayed by the workspace). */
  numbers: Record<string, string>;
  /** This iframe's project: its project name is tinted, the way "here" reads elsewhere. */
  currentCwd?: string;
  /** Session id of the tab showing in this project — highlighted like the project list's active row. */
  activeSessionId?: string;
  collapsed: boolean;
  /** A search is active: an empty result reads "no match", not "no sessions yet". */
  filtered?: boolean;
}

/**
 * The global scope of the session column: one row per session across all
 * projects, laid out like the recent-sessions board's rows — engine, title,
 * relative time and the "project.session" coordinate (round chip carries
 * run/unread; `·` when the session has no open tab), then the last user
 * message. The board groups rows under a project header; this flat list puts
 * the project name at the head of the second line instead.
 */
export const GlobalSessionList = memo(function GlobalSessionList({ sessions, numbers, currentCwd, activeSessionId, collapsed, filtered = false }: GlobalSessionListProps) {
  const { t } = useTranslation();
  if (sessions.length === 0) {
    return collapsed ? null : (
      <div className="px-2 py-6 text-center text-xs text-muted-foreground">{t(filtered ? 'sessions.noMatchingSessions' : 'sessions.noSessionsYet')}</div>
    );
  }
  return (
    <>
      {sessions.map((session) => {
        const key = `${session.cwd}\n${session.sessionId}`;
        const coordinate = numbers[key];
        const status = badgeStatus(session.status);
        const statusLabel = statusLabelOf(t, session.status);
        const isActive = session.cwd === currentCwd && session.sessionId === activeSessionId;
        const project = projectName(session.cwd);
        const title = session.title || session.sessionId;
        if (collapsed) {
          const label = `${project} · ${title}`;
          return (
            <button
              key={key}
              type="button"
              onClick={() => openSession(session)}
              data-tooltip={label}
              aria-label={label}
              aria-current={isActive ? 'true' : undefined}
              data-active={isActive || undefined}
              className={`flex w-full items-center justify-center py-1.5 rounded-md transition-colors ${isActive ? 'bg-brand/10' : 'hover:bg-hover'}`}
            >
              {/* The rail is one chip wide: the session half of the coordinate. */}
              <SessionNumberBadge
                sessionNumber={coordinate?.split('.')[1] ?? '·'}
                status={status}
                statusLabel={statusLabel}
                bot={session.bot}
              />
            </button>
          );
        }
        return (
          <div
            key={key}
            role="button"
            tabIndex={0}
            data-active={isActive || undefined}
            onClick={() => openSession(session)}
            onKeyDown={(e) => { if (e.key === 'Enter') openSession(session); }}
            className={`group/session-title rounded-md px-2 py-1.5 cursor-pointer transition-colors ${
              isActive ? 'bg-brand/10' : 'hover:bg-hover'
            }`}
          >
            <div className="flex items-center gap-1.5">
              <EngineBadge engine={session.engine} />
              <span className="text-sm text-foreground flex items-center gap-1 flex-1 min-w-0" data-tooltip={title}>
                <SessionTitle cwd={session.cwd} sessionId={session.sessionId} title={title} titleRevision={session.titleRevision} initialTitleReady editable={false} />
              </span>
              <span className="text-[10px] text-muted-foreground flex-shrink-0">
                {formatRelativeTime(t, session.lastActive)}
              </span>
              <SessionNumberBadge
                coordinate={coordinate}
                sessionNumber={coordinate ? undefined : '·'}
                status={status}
                statusLabel={statusLabel}
                bot={session.bot}
              />
            </div>
            <div className="text-xs text-muted-foreground truncate mt-0.5 pl-[22px]" data-tooltip={session.lastUserMessage || session.cwd}>
              <span className={session.cwd === currentCwd ? 'text-brand/80' : 'text-muted-foreground/70'}>{project}</span>
              {session.lastUserMessage && <> · {session.lastUserMessage}</>}
            </div>
          </div>
        );
      })}
    </>
  );
});
