'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';
import { Search, X } from 'lucide-react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
// Deep subpath, not the barrel — the barrel pulls in paths.ts (node fs/os/path).
import { encodePath } from '@cockpit/shared-utils/encodePath';
import { loadSessionsByProject } from '../effect/agentClient';
import { SessionTitle, effectiveTitle, useSessionTitleOverrides } from '../SessionTitle';
import { EngineBadge } from '../EngineBadge';
import { formatRelativeTime, statusLabelOf } from '../SessionRowParts';
import { dateGroupOf, type DateGroupKey } from '../ProjectSessionsModal';
import type { SessionListItem } from '../../shared/sessionDto';
import type { GlobalSession } from '../GlobalSessionMonitor';
import { MobileStatusChip, type OpenableSession } from './MobileSessionList';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

const DATE_GROUPS: ReadonlyArray<{ key: DateGroupKey; labelKey: string }> = [
  { key: 'today', labelKey: 'sessions.dateToday' },
  { key: 'yesterday', labelKey: 'sessions.dateYesterday' },
  { key: 'last7Days', labelKey: 'sessions.dateLast7Days' },
  { key: 'earlier', labelKey: 'sessions.dateEarlier' },
];

// The endpoint returns the whole project at once; rows are mounted in pages so a
// project with hundreds of sessions does not build them all on open.
const PAGE = 50;

const sessionIdOf = (s: SessionListItem) =>
  s.sessionId || pathBaseName(s.path).replace('.jsonl', '');

interface MobileProjectSessionsSheetProps {
  cwd: string;
  // The chat on screen — highlighted, and tapping it just closes the sheet.
  currentSessionId: string | null;
  // /ws/global-state feed, for the running / done-unread dots.
  globalSessions: GlobalSession[];
  onSelect: (session: OpenableSession) => void;
  onClose: () => void;
}

/**
 * Every session of the chat's project, as a bottom sheet over the chat (the header's
 * history button). The mobile counterpart of ProjectSessionsModal: same endpoint, same
 * date groups, same full-text search — minus the transcript preview, which a phone has
 * no room beside the list for; a tap opens the session.
 *
 * Scoped to ONE project on purpose: the cross-project recent list is already one Back
 * away, and what it cannot reach is this project's older sessions.
 *
 * `absolute`, not `fixed`: MobileApp's page track is transformed, so `fixed` would be
 * positioned against the 200%-wide track rather than this screen.
 */
export function MobileProjectSessionsSheet({ cwd, currentSessionId, globalSessions, onSelect, onClose }: MobileProjectSessionsSheetProps) {
  const { t } = useTranslation();
  const titleOverrides = useSessionTitleOverrides();
  // Android back gesture / system Back closes the sheet, like its ✕.
  useHistoryBackClose(onClose);
  // Touches stay in the sheet: a sideways drag no longer slides the whole chat
  // back to the list underneath. A drag from the left edge closes the sheet (= ✕).
  const rootRef = useRef<HTMLDivElement>(null);
  useEdgeSwipeBack(rootRef, onClose);
  const [sessions, setSessions] = useState<SessionListItem[] | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Reloaded on every open (the sheet unmounts on close), like the desktop board.
  useEffect(() => {
    let cancelled = false;
    BrowserRuntime.runPromiseExit(loadSessionsByProject<SessionListItem>(encodePath(cwd))).then((exit) => {
      if (cancelled) return;
      if (exit._tag === 'Success') {
        setSessions([...exit.value]);
        setLoadedAt(Date.now());
      } else {
        setError(true);
      }
    });
    return () => { cancelled = true; };
  }, [cwd]);

  // Search restarts from the top with a fresh page.
  useEffect(() => {
    setLimit(PAGE);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [keyword]);

  const statusById = useMemo(() => {
    const m = new Map<string, GlobalSession['status']>();
    for (const g of globalSessions) if (g.cwd === cwd) m.set(g.sessionId, g.status);
    return m;
  }, [globalSessions, cwd]);

  // Newest first, then filtered against the server-built full-text corpus (same
  // matching as ProjectSessionsModal).
  const filtered = useMemo(() => {
    if (!sessions) return [];
    const sorted = [...sessions].sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
    const k = keyword.trim().toLowerCase();
    if (!k) return sorted;
    return sorted.filter((s) => {
      const title = effectiveTitle(titleOverrides, cwd, sessionIdOf(s), s.title, s.titleRevision).toLowerCase();
      if (title.includes(k)) return true;
      if (s.searchText !== undefined) return s.searchText.includes(k);
      return [...s.firstMessages, ...s.lastMessages].some((m) => m.toLowerCase().includes(k));
    });
  }, [sessions, keyword, titleOverrides, cwd]);

  const groups = useMemo(() => {
    const out: Record<DateGroupKey, SessionListItem[]> = { today: [], yesterday: [], last7Days: [], earlier: [] };
    for (const s of filtered.slice(0, limit)) out[dateGroupOf(Date.parse(s.modifiedAt), loadedAt)].push(s);
    return out;
  }, [filtered, limit, loadedAt]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || limit >= filtered.length) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) setLimit((n) => n + PAGE);
  };

  const renderRow = (s: SessionListItem) => {
    const sessionId = sessionIdOf(s);
    const status = statusById.get(sessionId);
    const isCurrent = sessionId === currentSessionId;
    const lastMessage = s.lastMessages[s.lastMessages.length - 1] ?? s.firstMessages[0];
    const title = effectiveTitle(titleOverrides, cwd, sessionId, s.title, s.titleRevision);
    return (
      <button
        key={s.path}
        type="button"
        onClick={() => (isCurrent ? onClose() : onSelect({ cwd, sessionId, title }))}
        className={`flex w-full items-start gap-2.5 border-b border-border/50 px-4 py-3 text-left active:bg-active ${isCurrent ? 'bg-brand/10' : ''}`}
      >
        <span className="mt-0.5"><EngineBadge engine={s.engine} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              <SessionTitle editable={false} cwd={cwd} sessionId={sessionId} title={s.title} titleRevision={s.titleRevision} />
            </span>
            {status === 'loading' || status === 'unread' ? (
              <MobileStatusChip status={status} label={statusLabelOf(t, status)} />
            ) : null}
            <span className="flex-shrink-0 text-xs text-muted-foreground">
              {formatRelativeTime(t, Date.parse(s.modifiedAt))}
            </span>
          </div>
          {lastMessage && <div className="mt-0.5 truncate text-xs text-muted-foreground">{lastMessage}</div>}
        </div>
      </button>
    );
  };

  let body;
  if (!sessions) {
    body = <Hint text={error ? t('sessions.loadSessionsFailed') : t('sessions.loadingSessions')} />;
  } else if (filtered.length === 0) {
    body = <Hint text={keyword ? t('sessions.noMatchingSessions') : t('sessions.noSessionsYet')} />;
  } else {
    body = DATE_GROUPS.map(({ key, labelKey }) =>
      groups[key].length === 0 ? null : (
        <div key={key}>
          <div className="sticky top-0 z-10 border-b border-border/60 bg-card px-4 py-1.5 text-xs font-medium text-muted-foreground">
            {t(labelKey)}
          </div>
          {groups[key].map(renderRow)}
        </div>
      ),
    );
  }

  return (
    <div ref={rootRef} className="absolute inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex h-[85%] flex-col rounded-t-2xl border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-lv2">
        <div className="flex flex-shrink-0 items-center gap-2 px-4 pb-2 pt-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t('sessions.projectSessions')}</div>
            <div className="truncate text-xs text-muted-foreground">
              {pathBaseName(cwd)}
              {sessions ? ` · ${filtered.length}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-shrink-0 px-4 pb-2">
          <label className="flex items-center gap-2 rounded-xl border border-border bg-background px-3 py-2 focus-within:border-brand">
            <Search className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            <input
              type="search"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('sessions.searchSessions')}
              className="min-w-0 flex-1 bg-transparent text-base outline-none"
            />
          </label>
        </div>
        <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border">
          {body}
        </div>
      </div>
    </div>
  );
}

function Hint({ text }: { text: string }) {
  return <div className="px-4 py-8 text-center text-sm text-muted-foreground">{text}</div>;
}
