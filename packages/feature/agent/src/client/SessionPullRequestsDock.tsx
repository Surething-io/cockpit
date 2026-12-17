'use client';

import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GitPullRequest } from 'lucide-react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import type { SessionPullRequest } from '../shared/sessionDto';
import { loadSessionPullRequests } from './effect/agentClient';

/**
 * The PRs one session opened, read from its transcript. Fetched per session and
 * again whenever a run ends — a `gh pr create` lands mid-turn, and the transcript
 * index only sees it once the turn has been written.
 */
function useSessionPullRequests(cwd: string | undefined, sessionId: string | undefined, runActive: boolean): SessionPullRequest[] {
  const [state, setState] = useState<{ key: string; prs: SessionPullRequest[] } | null>(null);
  const key = cwd && sessionId ? `${cwd}\0${sessionId}` : '';
  useEffect(() => {
    if (!cwd || !sessionId || runActive) return;
    let cancelled = false;
    BrowserRuntime.runPromiseExit(loadSessionPullRequests(cwd, sessionId)).then((exit) => {
      if (!cancelled && exit._tag === 'Success') setState({ key: `${cwd}\0${sessionId}`, prs: exit.value });
    });
    return () => { cancelled = true; };
  }, [cwd, sessionId, runActive]);
  // Never show another session's PRs while this one loads.
  return state && state.key === key ? state.prs : NO_PRS;
}

const NO_PRS: SessionPullRequest[] = [];

/**
 * `#123` chips for the PRs this session opened, floating at the top-left of the
 * message area; a click opens the PR on GitHub. Rendered inside the chat pane's
 * own relative box, so it never spills into a neighbouring panel.
 */
export const SessionPullRequestsDock = memo(function SessionPullRequestsDock({
  cwd,
  sessionId,
  runActive,
}: {
  cwd?: string;
  sessionId?: string;
  runActive: boolean;
}) {
  const { t } = useTranslation();
  const prs = useSessionPullRequests(cwd, sessionId, runActive);
  if (prs.length === 0) return null;

  return (
    <div
      className="absolute left-3 top-3 z-10 flex max-w-[60%] flex-wrap items-center gap-1.5"
      role="toolbar"
      aria-label={t('chat.sessionPullRequests')}
      data-testid="session-pull-requests"
    >
      {prs.map((pr) => {
        return (
          <a
            key={pr.url}
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            data-tooltip={pr.title}
            className="flex h-7 items-center gap-1 rounded-full border border-border bg-card/90 px-2 text-xs text-muted-foreground shadow-lv1 backdrop-blur transition-colors hover:border-brand/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GitPullRequest className="h-3.5 w-3.5 text-brand" aria-hidden />
            <span>#{pr.number}</span>
          </a>
        );
      })}
    </div>
  );
});
