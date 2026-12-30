'use client';

import { SessionTitle } from '../SessionTitle';

import { useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pin, Bell, BellOff, Sun, Moon } from 'lucide-react';
import { useTheme, SessionNumberChip, sessionNumberRing, type SessionNumberStatus } from '@cockpit/shared-ui';
import { EngineBadge } from '../EngineBadge';
import { badgeStatus } from '../SessionNumberBadge';
import { statusLabelOf } from '../SessionRowParts';
import { usePinnedSessions } from '../usePinnedSessions';
import { usePushSubscription } from '../usePushSubscription';
import { sortSessionsForDisplay } from '../sessionOrder';
import type { GlobalSession } from '../GlobalSessionMonitor';
import { AssistantIcon } from '../AssistantIcon';
import { useAssistantSession } from '../useAssistantSession';
import { assistantStatus, type AssistantState } from '../../shared/assistant';
import { mobileSessionPath } from './mobileRoute';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// What the list needs to open a session — satisfied by both a recent
// GlobalSession and a pinned session.
export interface OpenableSession {
  cwd: string;
  sessionId: string;
  title?: string;
}

// Touch-friendly session list for /m: the assistant session, when one is marked, on a
// row that stays above the list (PDR-0007), then two entries:
//   - Recent: the realtime /ws/global-state feed (cross-project, sorted, every
//     retained session — up to 100).
//   - Pinned: user's "常用会话" (/api/pinned-sessions via usePinnedSessions).
interface MobileSessionListProps {
  onOpen: (session: OpenableSession) => void;
  onUseDesktop: () => void;
  // The /ws/global-state feed (useGlobalSessions, owned by MobileApp) and the
  // moment its last frame arrived, which relative times are cut against.
  sessions: GlobalSession[];
  now: number;
  initialAssistant?: AssistantState;
}

type Tab = 'recent' | 'pinned';

/**
 * The /m session chip ("会话圈"): status only, no digit.
 *
 * Desktop paints a faint wash so its numeral stays readable; with nothing to
 * read, the colour itself carries the state — a small solid dot, orange while
 * running (plus the spinning ring) and when done-unread, grey once seen.
 * Running vs unread is told apart by the ring alone, as on desktop.
 *
 * The chip box stays 12px so the ring (a ::after at inset:-2px around the box)
 * keeps its size; the dot inside is what shrinks. A Bot chip has no room for
 * an inner dot — the robot silhouette IS the fill — so it is painted solid.
 * `!` because SessionNumberChip sets its own h-4/w-4.
 */
export function MobileStatusChip({ status, bot, label }: { status: SessionNumberStatus; bot?: string; label?: string }) {
  const fill = status === 'normal' ? 'bg-muted-foreground/30' : 'bg-orange-11';
  return (
    <SessionNumberChip
      wash={bot ? `border-transparent ${fill}` : 'border-transparent'}
      ring={sessionNumberRing(status)}
      bot={bot}
      className={bot ? '' : 'h-3! w-3!'}
      ariaLabel={label}
    >
      {bot ? null : <span className={`h-2 w-2 rounded-full ${fill}`} />}
    </SessionNumberChip>
  );
}

export function MobileSessionList({ onOpen, onUseDesktop, sessions, now, initialAssistant }: MobileSessionListProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('recent');
  const { pinnedSessions } = usePinnedSessions();
  const { supported: pushSupported, isSubscribed, busy: pushBusy, subscribe, unsubscribe } = usePushSubscription();
  const { resolvedTheme, setTheme } = useTheme();

  const formatTime = useCallback((timestamp: number) => {
    const minutes = Math.floor((now - timestamp) / 60000);
    if (minutes < 1) return t('common.justNow');
    if (minutes < 60) return t('common.minutesAgo', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('common.hoursAgo', { count: hours });
    return t('common.daysAgo', { count: Math.floor(hours / 24) });
  }, [now, t]);

  const projectName = (cwd: string) => pathBaseName(cwd);
  const { session: assistant, asking } = useAssistantSession(initialAssistant);
  const assistantLive = assistant && sessions.find((s) => s.sessionId === assistant.sessionId && s.cwd === assistant.cwd);
  const assistantState = assistantStatus(asking, assistantLive?.status);
  const loadingCount = sessions.filter((s) => s.status === 'loading').length;
  // Same order as the desktop lists: running, then done-but-unread, then the
  // rest (see sessionOrder).
  // The assistant has its own row above them.
  const orderedSessions = useMemo(() => sortSessionsForDisplay(sessions.filter((s) => s !== assistantLive)), [sessions, assistantLive]);

  /** A session's lines, beside whatever marks the row; `note` stands in for the time. */
  const sessionText = (session: OpenableSession & Partial<GlobalSession>, note?: React.ReactNode) => (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className="truncate text-sm font-medium">{projectName(session.cwd)}</span>
        <span className="ml-auto flex-shrink-0 text-xs text-muted-foreground">
          {note ?? (session.lastActive !== undefined && formatTime(session.lastActive))}
        </span>
        {session.engine && <EngineBadge engine={session.engine} />}
      </div>
      {(session.lastUserMessage || session.title) && (
        <div className="mt-0.5 truncate text-xs text-foreground/70">
          <SessionTitle editable={false} cwd={session.cwd} sessionId={session.sessionId} title={session.title || session.lastUserMessage || session.sessionId} titleRevision={session.titleRevision} />
        </div>
      )}
      {session.lastUserMessage && session.lastUserMessage !== session.title && (
        <div className="mt-0.5 truncate text-xs text-muted-foreground">{session.lastUserMessage}</div>
      )}
    </div>
  );

  const tabBtn = (key: Tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(key)}
      className={`flex-1 border-b-2 pb-2 pt-1 text-sm font-medium transition-colors ${
        tab === key
          ? 'border-brand text-brand'
          : 'border-transparent text-muted-foreground'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-[100dvh] flex-col bg-card">
      {/* Header: tab switch + desktop escape hatch */}
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border px-3 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))]">
        <div className="flex flex-1 items-center gap-2">
          {tabBtn('recent', t('sessions.recentSessions'))}
          {tabBtn('pinned', t('sessions.favorites'))}
        </div>
        {pushSupported && (
          <button
            type="button"
            onClick={isSubscribed ? unsubscribe : subscribe}
            disabled={pushBusy}
            aria-label={isSubscribed
              ? t('mobile.disableNotifications', { defaultValue: 'Disable notifications' })
              : t('mobile.enableNotifications', { defaultValue: 'Enable notifications' })}
            className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg active:bg-active disabled:opacity-40 ${
              isSubscribed ? 'text-brand' : 'text-muted-foreground'
            }`}
          >
            {isSubscribed ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          aria-label={t('mobile.toggleTheme', { defaultValue: 'Toggle theme' })}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={onUseDesktop}
          className="flex-shrink-0 rounded-lg px-2 py-1 text-xs text-muted-foreground active:bg-active"
        >
          {t('mobile.useDesktop')}
        </button>
      </div>

      {/* The row of any other session, with the assistant's mark for its status chip. */}
      {assistant && (
        <div className="flex-shrink-0">
          <SessionRowLink session={{ ...assistant, title: assistantLive?.title }} onOpen={onOpen}>
            <span className="relative mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center" role="img" aria-label={[t('assistant.title'), assistantState && t(`assistant.${assistantState}`)].filter(Boolean).join(' · ')}>
              <AssistantIcon className="h-5 w-5 text-brand" />
              {assistantState && (
                <span className="absolute -right-1 -top-1 flex rounded-full bg-card p-0.5">
                  {assistantState === 'asking'
                    ? <span className="h-2 w-2 rounded-full bg-amber-9" />
                    : <MobileStatusChip status={badgeStatus(assistantLive?.status)} />}
                </span>
              )}
            </span>
            {sessionText(assistantLive ?? { ...assistant, title: t('assistant.title') }, assistantState === 'asking'
              ? <span className="text-amber-11">{t('assistant.asking')}</span> : null)}
          </SessionRowLink>
        </div>
      )}

      {/* Running count (recent tab only) */}
      {tab === 'recent' && loadingCount > 0 && (
        <div className="flex-shrink-0 border-b border-border/50 px-4 py-1.5 text-xs text-orange-11">
          {t('sessions.runningCount', { count: loadingCount })}
        </div>
      )}

      {/* List */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'recent' ? (
          orderedSessions.length === 0 ? (
            <Empty text={t('sessions.noSessions')} />
          ) : (
            orderedSessions.map((session) => (
              <SessionRowLink
                key={`${session.cwd}-${session.sessionId}`}
                session={{ cwd: session.cwd, sessionId: session.sessionId, title: session.title }}
                onOpen={onOpen}
              >
                {/* Same round status chip as the desktop lists, as a solid dot
                    (MobileStatusChip): orange + spinning ring while running, orange
                    alone once done-but-unread, grey after it is seen. No digit:
                    /m has no session numbers. */}
                <span className="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center">
                  <MobileStatusChip status={badgeStatus(session.status)} bot={session.bot} label={statusLabelOf(t, session.status)} />
                </span>
                {sessionText(session)}
              </SessionRowLink>
            ))
          )
        ) : pinnedSessions.length === 0 ? (
          <Empty text={t('sessions.noFavorites')} />
        ) : (
          pinnedSessions.map((p) => (
            <SessionRowLink
              key={`${p.cwd}-${p.sessionId}`}
              session={{ cwd: p.cwd, sessionId: p.sessionId, title: p.title }}
              onOpen={onOpen}
            >
              <Pin className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium"><SessionTitle editable={false} cwd={p.cwd} sessionId={p.sessionId} title={p.title || projectName(p.cwd)} /></div>
                <div className="truncate text-xs text-muted-foreground">{projectName(p.cwd)}</div>
              </div>
              <span className="mt-0.5"><EngineBadge engine={p.engine} /></span>
            </SessionRowLink>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * One session row: a real link to the session's /m deep link.
 *
 * The list paints from server-rendered HTML a second or more before the page's
 * JS can handle a tap, and a tap on a plain button in that window is lost —
 * the user taps again and the open "feels slow". As a link, a tap that early
 * navigates to the deep link, which MobileApp opens directly. Once hydrated, a
 * plain tap is taken over for the in-page slide; modified clicks (new tab,
 * copy link) keep the browser's behaviour.
 */
function SessionRowLink({ session, onOpen, children }: {
  session: OpenableSession;
  onOpen: (session: OpenableSession) => void;
  children: React.ReactNode;
}) {
  return (
    <a
      href={mobileSessionPath(session.cwd, session.sessionId)}
      data-session-row
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen(session);
      }}
      className="flex w-full items-start gap-3 border-b border-border/50 px-4 py-3.5 text-left text-inherit no-underline active:bg-active"
    >
      {children}
    </a>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-4 py-8 text-center text-sm text-muted-foreground">{text}</div>;
}
