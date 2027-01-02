'use client';

import React, { useState, useRef, useEffect, useCallback, useLayoutEffect, useMemo } from 'react';

import { TabInfo } from './useTabState';
import { isImeKey, SessionNumberChip, sessionNumberRing, sessionNumberWash, type SessionNumberStatus } from '@cockpit/shared-ui';
import { AssistantIcon, SessionTitle, useSessionTitleOverrides, effectiveTitle, orderScheduledTasks, COLUMN_HEADER_ROW, EngineBadge, EngineIcon, ENGINE_IDS, ENGINE_LABELS, ScheduleTaskPopover, isApiKeyEngine, type ApiKeyEngine, type EngineAccentId, type ScheduleTaskParams } from '@cockpit/feature-agent';
import { Portal, usePanelPortalTarget, useLocalFlag, usePageVisible } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { AlarmClock, BrushCleaning, History, PanelLeftClose, PanelLeftOpen, Plus, Search, Star, X } from 'lucide-react';
import { GlobalSessionList } from './GlobalSessionList';
import { PullRequestSessionList } from './PullRequestSessionList';
import { buildColumnPullRequestRows, filterPullRequestRows, filterSessions, filterTasks, type TitleOf } from './sessionListSearch';
import { ScheduledTaskList, useColumnScheduledTasks } from './ScheduledTaskList';
import { SESSION_LIST_SCOPES, useGlobalSessions, useSessionListScope, type SessionListScope } from './globalSessionsRelay';

// ============================================
// Session number: circular shape pairs with the project number while keeping
// the two navigation levels immediately distinguishable. Run/unread state lives
// directly on this marker: a spinning ring while running, solid orange when done.
//
// A Bot-dispatched session (feature-agent shared/botSession.ts) keeps its number
// and changes the chip's SHAPE — the circle becomes a robot head. Nothing is
// added beside the number and nothing is taken from it: the marker rides on the
// one piece of chrome every tab already has, and the status colours keep meaning
// exactly what they meant. The two shapes live in SessionNumberChip.
// ============================================

function TabNumberIcon({ number, status, statusLabel, isActive, pinned, bot }: { number: number; status: SessionNumberStatus; statusLabel?: string; isActive: boolean; pinned: boolean; bot?: string }) {
  const wash = status !== 'normal'
    ? sessionNumberWash(status, isActive)
    : pinned
      ? 'border-transparent bg-amber-9 text-black/80'
      : isActive
        ? 'border-transparent bg-brand/25 text-brand'
        : 'border-transparent bg-muted-foreground/25 text-foreground/75';

  return (
    <SessionNumberChip
      wash={wash}
      ring={sessionNumberRing(status)}
      bot={bot}
      role={status !== 'normal' ? 'status' : undefined}
      ariaLabel={bot ? [statusLabel, `Bot session: @${bot}`].filter(Boolean).join(' · ') : statusLabel}
      ariaHidden={status === 'normal' && !bot}
    >
      {number}
    </SessionNumberChip>
  );
}

// The row reveals its hover actions (and hides the engine badge) on
// focus-within too, for keyboard users. A mouse click leaves focus on the
// clicked button, which kept the row stuck in that state after the pointer
// left — the engine badge vanished. Drop focus after a mouse click only
// (detail > 0); keyboard activation (detail 0) keeps it.
function releaseMouseFocus(e: React.MouseEvent<HTMLElement>) {
  if (e.detail > 0) e.currentTarget.blur();
}

// ============================================
// NewTabButton with engine picker popover
// ============================================

function NewTabButton({ onNewTab, onNewCodexTab, onNewGrokTab, onNewAgyTab, onNewEngineTab, onNewOllamaTab, collapsed = false }: { onNewTab: () => void; onNewCodexTab?: () => void; onNewGrokTab?: () => void; onNewAgyTab?: () => void; onNewEngineTab?: (engine: ApiKeyEngine) => void; onNewOllamaTab?: () => void; collapsed?: boolean }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  // Button top in portal coordinates, for flipping the menu above it.
  const flipTopRef = useRef(0);
  const panelTarget = usePanelPortalTarget();
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) &&
          btnRef.current && !btnRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      // Compute position relative to portal target (panel wrapper or viewport).
      // When inside a PanelPortalProvider the portaled element's `position: fixed`
      // is relative to the panel wrapper (containing block), so we subtract the
      // wrapper's viewport origin. With document.body fallback the origin is (0,0).
      const origin = panelTarget?.getBoundingClientRect();
      const ox = origin?.left ?? 0;
      const oy = origin?.top ?? 0;
      // Position: below the button, left-aligned — the list sits at the panel's
      // left edge, so the menu opens rightwards into the chat area.
      setPos({
        top: rect.bottom + 4 - oy,
        left: rect.left - ox,
      });
      flipTopRef.current = rect.top - 4 - oy;
    }
    setOpen(v => !v);
  };

  // The button trails the session list, so with many rows it sits near the
  // bottom edge — open upwards when the menu would run off the window.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!open || !el) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) {
      setPos(p => ({ ...p, top: Math.max(8, flipTopRef.current - r.height) }));
    }
  }, [open]);

  const pick = (engine: EngineAccentId) => {
    setOpen(false);
    if (engine === 'codex') onNewCodexTab?.();
    else if (engine === 'grok') onNewGrokTab?.();
    else if (engine === 'agy') onNewAgyTab?.();
    else if (isApiKeyEngine(engine)) onNewEngineTab?.(engine);
    else if (engine === 'ollama') onNewOllamaTab?.();
    else onNewTab();
  };

  return (
    <>
      <button
        ref={btnRef}
        onClick={toggle}
        // Folded rail: the plus alone — the label wrapped one character per line.
        className={`flex-shrink-0 flex items-center gap-1.5 ${collapsed ? 'p-2' : 'pl-2 pr-3 py-1.5'} text-sm text-foreground hover:bg-hover rounded-md transition-colors`}
        title={collapsed ? t('tabBar.newTab') : undefined}
        aria-label={collapsed ? t('tabBar.newTab') : undefined}
      >
        <Plus className="w-5 h-5" />
        {!collapsed && t('tabBar.newTab')}
      </button>
      {open && <Portal>
        <div
          ref={menuRef}
          className="fixed z-[9999] bg-popover border border-border rounded-lg shadow-lv2 py-1 min-w-[140px]"
          style={{ top: pos.top, left: pos.left }}
        >
          {/* Driven by ENGINE_IDS rather than six hand-written rows: the labels and the
              marks now come from the same table the tab chips and the picker pill use,
              and a new engine appears here without a seventh copy being written. */}
          {ENGINE_IDS.map((id) => (
            <button
              key={id}
              onClick={() => pick(id)}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-foreground hover:bg-brand/10 transition-colors whitespace-nowrap"
            >
              <EngineIcon engine={id} className="h-3.5 w-3.5" />
              {ENGINE_LABELS[id]}
            </button>
          ))}
        </div>
      </Portal>}
    </>
  );
}

// ============================================
// Scheduler popover for one row — portaled and fixed, because the rows sit in a
// scrolling column that would clip it. Opens to the right of the list, level
// with the row, nudged up when it would run off the bottom.
// ============================================

function RowSchedulePopover({ anchor, onClose, onCreate }: { anchor: { top: number; left: number }; onClose: () => void; onCreate: (params: ScheduleTaskParams) => void | false }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchor.top);
  const [left, setLeft] = useState(anchor.left);
  const target = usePanelPortalTarget();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      setTop(Math.max(8, Math.min(anchor.top, window.innerHeight - el.offsetHeight - 8)));
      setLeft(Math.max(8, Math.min(anchor.left, (target?.clientWidth || window.innerWidth) - el.offsetWidth - 8)));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, target]);
  return (
    <Portal>
      <div ref={ref} className="fixed z-[9999]" style={{ top, left }}>
        <ScheduleTaskPopover unanchored onClose={onClose} onCreate={onCreate} />
      </div>
    </Portal>
  );
}

// ============================================
// TabBar component — a vertical list of the open sessions
// ============================================

interface TabBarProps {
  tabs: TabInfo[];
  titlesLoading?: boolean;
  /** Which tab the list highlights. In side-by-side this is the FOCUSED pane's
   *  tab, not the primary one — the highlight answers "which session am I
   *  looking at", and with two panes open that moves with focus. */
  selectedTabId: string;
  /** Tabs currently on screen (one, or two side by side). The focused one gets
   *  the full highlight; the other a lighter mark, so the list says what both
   *  panes show. */
  visibleTabIds?: readonly string[];
  unreadTabs: Set<string>;
  /** Running sessions restored from the authoritative server snapshot. */
  globalLoadingTabs: Set<string>;
  dragTabIndex: number | null;
  dragOverTabIndex: number | null;
  isPinned?: (tabId: string) => boolean;
  /** Row hover actions. Favorite needs a session id (a blank chat has none);
   *  scheduling needs the tab's project. */
  onTogglePin?: (tabId: string) => void;
  onScheduleTask?: (tabId: string, params: ScheduleTaskParams) => void | false;
  /** The session the floating assistant bubble opens (PDR-0007), and marking it. */
  assistantSessionId?: string;
  onToggleAssistant?: (tabId: string) => void;
  onSwitchTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseAllTabs?: () => void;
  onNewTab: () => void;
  onNewCodexTab?: () => void;
  onNewGrokTab?: () => void;
  onNewAgyTab?: () => void;
  /** New tab on an API-key engine (deepseek, kimi, glm, ark). */
  onNewEngineTab?: (engine: ApiKeyEngine) => void;
  onNewOllamaTab?: () => void;
  /** Open the current project's session list. Only passed when a project
   *  (cwd) is open — when omitted, the entry button is not rendered. */
  onOpenProjectSessions?: () => void;
  onDragStart: (index: number) => void;
  onDragOver: (e: React.DragEvent, index: number) => void;
  onDrop: (index: number) => void;
  onDragEnd: () => void;
}

// Same range as the Explorer file tree (FileBrowserModal TREE_WIDTH_*), so the
// two left columns line up by default.
const LIST_WIDTH_MIN = 320;
const LIST_WIDTH_MAX = LIST_WIDTH_MIN * 1.5;
// Folded: a rail one session number wide (TabNumberIcon + row padding).
const COLLAPSED_WIDTH = 44;
/** Browser-local: whether the column is folded to its number rail. */
const TAB_LIST_COLLAPSED = 'cockpit:tab-list-collapsed';

type CrossScope = Exclude<SessionListScope, 'project'>;

interface ScopeBodyProps {
  scope: CrossScope;
  keyword: string;
  currentCwd?: string;
  activeSessionId?: string;
  collapsed: boolean;
  onCount: (n: number) => void;
}

/** All / PR rows — the relayed session snapshot, filtered by the search box. */
function SessionScopeBody({ scope, keyword, currentCwd, activeSessionId, collapsed, onCount }: ScopeBodyProps) {
  const { sessions, numbers, pullRequestSessions } = useGlobalSessions();
  const titleOverrides = useSessionTitleOverrides();
  const titleOf = useCallback<TitleOf>(
    (s) => effectiveTitle(titleOverrides, s.cwd, s.sessionId, s.title || s.sessionId, s.titleRevision),
    [titleOverrides],
  );
  const visibleSessions = useMemo(
    () => (scope === 'global' ? filterSessions(sessions, keyword, titleOf) : sessions),
    [scope, sessions, keyword, titleOf],
  );
  const pullRequestRows = useMemo(
    () => (scope === 'pr' ? filterPullRequestRows(buildColumnPullRequestRows(pullRequestSessions, sessions, titleOf), keyword, titleOf) : []),
    [scope, pullRequestSessions, sessions, keyword, titleOf],
  );
  const count = scope === 'pr' ? pullRequestRows.length : visibleSessions.length;
  useEffect(() => { onCount(count); }, [count, onCount]);
  const filtered = keyword.trim() !== '';
  return scope === 'pr'
    ? <PullRequestSessionList rows={pullRequestRows} filtered={filtered} numbers={numbers} currentCwd={currentCwd} activeSessionId={activeSessionId} collapsed={collapsed} />
    : <GlobalSessionList sessions={visibleSessions} filtered={filtered} numbers={numbers} currentCwd={currentCwd} activeSessionId={activeSessionId} collapsed={collapsed} />;
}

/** Task rows — this iframe's own task fetch, board order, filtered by the search box. */
function TaskScopeBody({ keyword, currentCwd, activeSessionId, collapsed, onCount }: ScopeBodyProps) {
  const { numbers } = useGlobalSessions();
  const tasks = useColumnScheduledTasks();
  const visibleTasks = useMemo(() => filterTasks(orderScheduledTasks(tasks), keyword), [tasks, keyword]);
  useEffect(() => { onCount(visibleTasks.length); }, [visibleTasks.length, onCount]);
  return <ScheduledTaskList tasks={visibleTasks} filtered={keyword.trim() !== ''} numbers={numbers} currentCwd={currentCwd} activeSessionId={activeSessionId} collapsed={collapsed} />;
}

/** Cross-project scope: search box + the scope's rows, mounted only while shown. */
function CrossProjectScope({ scope, currentCwd, activeSessionId, collapsed, onCount }: Omit<ScopeBodyProps, 'keyword'>) {
  const { t } = useTranslation();
  // Transient, per scope (the component is keyed by scope): a search is a
  // momentary lookup, not a view setting worth remembering.
  const [keyword, setKeyword] = useState('');
  // Folded to the rail there is no room for the box; the rail shows everything.
  const activeKeyword = collapsed ? '' : keyword;
  const [count, setCount] = useState(0);
  const handleCount = useCallback((n: number) => { setCount(n); onCount(n); }, [onCount]);
  // Each project iframe has its own copy of this list, with its own scroll.
  // Opening a row in another project lands on that iframe's copy, usually
  // still scrolled to the top — bring the row being viewed into sight, once
  // the frame is actually shown (a hidden frame has no layout to scroll).
  const rootRef = useRef<HTMLDivElement>(null);
  const visible = usePageVisible();
  const hasRows = count > 0;
  useEffect(() => {
    if (!visible || !hasRows) return;
    rootRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [visible, hasRows, currentCwd, activeSessionId, scope]);
  const placeholder = t(scope === 'pr' ? 'sessions.searchPullRequests' : scope === 'tasks' ? 'tabBar.searchTasks' : 'sessions.searchSessions');
  const bodyProps: ScopeBodyProps = { scope, keyword: activeKeyword, currentCwd, activeSessionId, collapsed, onCount: handleCount };
  return (
    <div ref={rootRef} className="space-y-0.5">
      {!collapsed && (
        <div className="sticky top-0 z-10 -mx-1.5 -mt-1.5 mb-1.5 px-1.5 pt-1.5 pb-2 bg-card">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e)) return
                if (e.key === 'Escape' && keyword) { e.stopPropagation(); setKeyword(''); }
              }}
              placeholder={placeholder}
              aria-label={placeholder}
              className="w-full rounded-md border border-border bg-background py-1 pl-7 pr-6 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-brand"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="absolute right-1 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                aria-label={t('tabBar.clearSearch')}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}
      {scope === 'tasks' ? <TaskScopeBody {...bodyProps} /> : <SessionScopeBody {...bodyProps} />}
    </div>
  );
}

const SCOPE_LABEL_KEYS: Record<SessionListScope, string> = {
  project: 'tabBar.scopeProject',
  global: 'tabBar.scopeGlobal',
  pr: 'tabBar.scopePr',
  tasks: 'tabBar.scopeTasks',
};

/** Scope switch (this project's tabs / every project's sessions / their PRs) that doubles as the column title. */
function ScopeSwitch({ scope, onChange, count }: { scope: SessionListScope; onChange: (scope: SessionListScope) => void; count: number }) {
  const { t } = useTranslation();
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="inline-flex flex-shrink-0 items-center rounded-md bg-muted p-0.5" role="group" aria-label={t('sessions.sessionList')}>
        {SESSION_LIST_SCOPES.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => onChange(value)}
            aria-pressed={scope === value}
            className={`px-2 py-0.5 rounded text-sm transition-colors ${
              scope === value ? 'bg-background text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t(SCOPE_LABEL_KEYS[value])}
          </button>
        ))}
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
    </span>
  );
}

/**
 * The open sessions of this project as a resizable column on the left of the
 * agent panel (it replaced the horizontal tab strip): an action row
 * (side-by-side, close all) over one row per tab — number chip carrying
 * run/unread state, title, engine mark that turns into a close button on hover —
 * followed by new session and project sessions. Drag rows to reorder. Only OPEN tabs live here; past sessions are
 * reached through the project-sessions board.
 */
export function TabBar({
  tabs,
  titlesLoading = false,
  selectedTabId,
  visibleTabIds,
  unreadTabs,
  globalLoadingTabs,
  dragTabIndex,
  dragOverTabIndex,
  isPinned,
  onTogglePin,
  onScheduleTask,
  assistantSessionId,
  onToggleAssistant,
  onSwitchTab,
  onCloseTab,
  onCloseAllTabs,
  onNewTab,
  onNewCodexTab,
  onNewGrokTab,
  onNewAgyTab,
  onNewEngineTab,
  onNewOllamaTab,
  onOpenProjectSessions,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: TabBarProps) {
  const { t } = useTranslation();
  // Dragged width, not persisted — same transient policy as the Explorer tree.
  const [width, setWidth] = useState(LIST_WIDTH_MIN);
  // Folded to a rail of session numbers, so a narrow window gives the chat the
  // width; switching sessions still works from the rail. Kept in this browser
  // and shared by every open project (useLocalFlag).
  const [collapsed, setCollapsed] = useLocalFlag(TAB_LIST_COLLAPSED);
  const toggleCollapsed = useCallback(() => setCollapsed(!collapsed), [collapsed, setCollapsed]);
  // Project tabs vs every project's recent sessions; same browser-local policy.
  const [scope, setScope] = useSessionListScope();
  const globalScope = scope !== 'project';
  const [globalCount, setGlobalCount] = useState(0);
  const selectedTab = tabs.find((tab) => tab.id === selectedTabId);
  const currentCwd = selectedTab?.cwd || tabs.find((tab) => tab.cwd)?.cwd;
  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelTarget = usePanelPortalTarget();
  const [scheduling, setScheduling] = useState<{ tabId: string; top: number; left: number } | null>(null);

  const toggleScheduler = (tabId: string, row: HTMLElement) => {
    if (scheduling?.tabId === tabId) { setScheduling(null); return; }
    // Fixed coordinates are relative to the panel portal target (see NewTabButton).
    const origin = panelTarget?.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const listRight = listRef.current?.getBoundingClientRect().right ?? r.right;
    setScheduling({ tabId, top: r.top - (origin?.top ?? 0), left: listRight + 8 - (origin?.left ?? 0) });
  };

  // Mouse only: on touch, a horizontal drag belongs to the three-panel swipe.
  const handleResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    resizeRef.current = { startX: e.clientX, startWidth: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, [width]);

  const handleResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeRef.current;
    if (!drag) return;
    const next = drag.startWidth + (e.clientX - drag.startX);
    setWidth(Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, next)));
  }, []);

  const handleResizeEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  return (
    <div ref={listRef} className="relative flex-shrink-0 h-full flex flex-col border-r border-border bg-card" style={{ width: collapsed ? COLLAPSED_WIDTH : width }}>
      {/* Divider — 5px hit area centred on the right border, drag to resize */}
      {!collapsed && <div
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        className="absolute inset-y-0 -right-[3px] w-[5px] z-10 cursor-col-resize group touch:hidden"
      >
        <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-px group-hover:bg-brand transition-colors" />
      </div>}
      {/* Action row — layout controls only; the actions that ADD rows sit at the
          end of the list below, where the new row will land. Same declared
          height as the chat column's header beside it, so the two bottom
          borders form one line (see columnHeaderRow.ts). The inner wrapper
          keeps this row's tighter gap instead of the shared one. */}
      <div className={`${COLUMN_HEADER_ROW} ${collapsed ? 'justify-center' : 'px-2'}`}>
        {collapsed ? (
          <button
            onClick={toggleCollapsed}
            className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors"
            title={t('tabBar.expandList')}
            aria-label={t('tabBar.expandList')}
            aria-expanded={false}
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        ) : (
        <div className="flex-1 min-w-0 flex items-center gap-0.5">
          {/* Column title, so the bar is not just two icons floating right. */}
          <span className="pl-0.5 min-w-0">
            <ScopeSwitch scope={scope} onChange={setScope} count={globalScope ? globalCount : tabs.length} />
          </span>
          {/* Close-all — one click closes every tab (resets to a single blank
              tab). The split toggle used to sit here; it moved to the chat
              column's top-right corner (PaneShell), since it changes that
              area's layout, not this list. */}
          {onCloseAllTabs && !globalScope && (
            <>
              <button
                onClick={onCloseAllTabs}
                className={`ml-auto flex-shrink-0 p-1.5 text-muted-foreground hover:text-destructive hover:bg-hover rounded transition-colors`}
                title={t('tabBar.closeAll')}
                aria-label={t('tabBar.closeAll')}
              >
                {/* A broom: "clear the list". Not a bare x (reads as "close this
                    sidebar"), not a trash can (sessions are not deleted, only
                    their tabs closed), and not ListX — its x is a few pixels at
                    this size and the glyph read as a plain list. */}
                <BrushCleaning className="w-4 h-4" />
              </button>
            </>
          )}
          <button
            onClick={toggleCollapsed}
            className={`${onCloseAllTabs && !globalScope ? '' : 'ml-auto '}flex-shrink-0 p-1.5 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors`}
            title={t('tabBar.collapseList')}
            aria-label={t('tabBar.collapseList')}
            aria-expanded
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        </div>
        )}
      </div>

      {/* Open sessions */}
      <div className={`flex-1 min-h-0 overflow-y-auto ${collapsed ? 'p-1' : 'p-1.5'} space-y-0.5`}>
        {scope !== 'project' && (
          <CrossProjectScope key={scope} scope={scope} currentCwd={currentCwd} activeSessionId={selectedTab?.sessionId} collapsed={collapsed} onCount={setGlobalCount} />
        )}
        {/* Cached labels arrive with the restored rows; refresh never hides them. */}
        {!globalScope && tabs.map((tab, index) => {
          const isActive = tab.id === selectedTabId;
          const isVisible = !isActive && (visibleTabIds?.includes(tab.id) ?? false);
          const pinned = isPinned?.(tab.id) ?? false;
          const assistant = !!tab.sessionId && tab.sessionId === assistantSessionId;
          const status: SessionNumberStatus = tab.isLoading || globalLoadingTabs.has(tab.id)
            ? 'loading'
            : unreadTabs.has(tab.id) && !isActive
              ? 'unread'
              : 'normal';
          if (collapsed) {
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSwitchTab(tab.id)}
                data-tooltip={tab.title}
                aria-label={tab.title}
                aria-current={isActive ? 'true' : undefined}
                className={`flex w-full items-center justify-center py-1.5 rounded-md transition-colors ${
                  isActive ? 'bg-brand/10' : isVisible ? 'bg-secondary/60' : 'hover:bg-hover'
                }`}
              >
                <span className="h-4 w-4">
                  <TabNumberIcon
                    number={index + 1}
                    status={status}
                    statusLabel={status === 'loading' ? t('sessions.running') : status === 'unread' ? t('sessions.done') : undefined}
                    isActive={isActive}
                    pinned={pinned}
                    bot={tab.bot}
                  />
                </span>
              </button>
            );
          }
          return (
            <div
              key={tab.id}
              draggable
              onDragStart={() => onDragStart(index)}
              onDragOver={(e) => onDragOver(e, index)}
              onDrop={() => onDrop(index)}
              onDragEnd={onDragEnd}
              onClick={() => onSwitchTab(tab.id)}
              className={`group group/session-title flex items-center gap-2 px-2 py-1.5 text-sm cursor-pointer rounded-md transition-colors ${
                isActive
                  ? 'bg-brand/10 text-foreground font-medium'
                  : isVisible
                    ? 'bg-secondary/60 text-foreground'
                    : 'text-muted-foreground hover:bg-hover hover:text-foreground'
              } ${dragTabIndex === index ? 'opacity-50' : ''} ${
                dragOverTabIndex === index && dragTabIndex !== index ? 'ring-1 ring-inset ring-brand' : ''
              }`}
            >
              {/* The number shows the favorite colour and also toggles it — a
                  quicker target than the hover star. A blank chat has no session
                  id to favorite, so its number stays a plain marker. */}
              {onTogglePin && tab.sessionId ? (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); releaseMouseFocus(e); onTogglePin(tab.id); }}
                  className="h-4 w-4 flex-shrink-0 rounded-full transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  data-tooltip={t(pinned ? 'sessions.removeFavorite' : 'sessions.addFavorite')}
                  aria-label={t(pinned ? 'sessions.removeFavorite' : 'sessions.addFavorite')}
                  aria-pressed={pinned}
                >
                  <TabNumberIcon
                    number={index + 1}
                    status={status}
                    statusLabel={status === 'loading' ? t('sessions.running') : status === 'unread' ? t('sessions.done') : undefined}
                    isActive={isActive}
                    pinned={pinned}
                    bot={tab.bot}
                  />
                </button>
              ) : (
                <div className="h-4 w-4 flex-shrink-0">
                  <TabNumberIcon
                    number={index + 1}
                    status={status}
                    statusLabel={status === 'loading' ? t('sessions.running') : status === 'unread' ? t('sessions.done') : undefined}
                    isActive={isActive}
                    pinned={pinned}
                    bot={tab.bot}
                  />
                </div>
              )}
              <span className="flex flex-1 items-center gap-1 min-w-0">
                <SessionTitle cwd={tab.cwd || ''} sessionId={tab.sessionId || ''} title={tab.title} initialTitleReady={tab.titleReady || titlesLoading} />
              </span>
              {/* Hover actions (they used to sit in the composer toolbar): they act
                  on a session, so they live on its row. The scheduler stays shown
                  while its popover is open. */}
              {onTogglePin && tab.sessionId && (
                <button
                  onClick={(e) => { e.stopPropagation(); releaseMouseFocus(e); onTogglePin(tab.id); }}
                  className={`hidden group-hover:flex touch:flex group-focus-within:flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-muted ${pinned ? 'text-amber-9' : 'text-muted-foreground hover:text-amber-9'}`}
                  data-tooltip={t(pinned ? 'sessions.removeFavorite' : 'sessions.addFavorite')}
                  aria-label={t(pinned ? 'sessions.removeFavorite' : 'sessions.addFavorite')}
                  aria-pressed={pinned}
                >
                  <Star className="h-3.5 w-3.5" fill={pinned ? 'currentColor' : 'none'} />
                </button>
              )}
              {/* Stays shown on the assistant itself: that is how the list says which one it is. */}
              {onToggleAssistant && tab.sessionId && (
                <button
                  onClick={(e) => { e.stopPropagation(); releaseMouseFocus(e); onToggleAssistant(tab.id); }}
                  className={`${assistant ? 'flex text-brand' : 'hidden group-hover:flex touch:flex group-focus-within:flex text-muted-foreground hover:text-brand'} h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-muted`}
                  data-tooltip={t(assistant ? 'assistant.unmark' : 'assistant.mark')}
                  aria-label={t(assistant ? 'assistant.unmark' : 'assistant.mark')}
                  aria-pressed={assistant}
                >
                  <AssistantIcon className="h-3.5 w-3.5" />
                </button>
              )}
              {onScheduleTask && tab.cwd && (
                <button
                  // Keep the popover's outside-click from closing it just before
                  // this click would toggle it — that reopened it.
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); toggleScheduler(tab.id, e.currentTarget.closest('[draggable]') as HTMLElement); }}
                  className={`${scheduling?.tabId === tab.id ? 'flex text-brand bg-brand/10' : 'hidden group-hover:flex touch:flex group-focus-within:flex text-muted-foreground hover:text-foreground hover:bg-muted'} h-5 w-5 shrink-0 items-center justify-center rounded`}
                  data-tooltip={t('chat.scheduledTasks')}
                  aria-label={t('chat.scheduledTasks')}
                >
                  {/* AlarmClock, not a plain clock: the clock is "history" at
                      the end of the list. */}
                  <AlarmClock className="h-3.5 w-3.5" />
                </button>
              )}
              {/* Engine and close share one trailing slot. Status belongs to the
                  session number, so engine identity stays visible. */}
              <span className="relative h-4 w-4 shrink-0">
                <span className="absolute inset-0 inline-flex items-center justify-center transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 touch:opacity-0">
                  <EngineBadge engine={tab.engine} size="sm" />
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className="absolute inset-0 flex items-center justify-center rounded opacity-0 transition-opacity hover:bg-muted group-hover:opacity-100 touch:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  data-tooltip={t('tabBar.closeTab')}
                  aria-label={t('tabBar.closeTab')}
                >
                  <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </span>
            </div>
          );
        })}
        {/* Add rows: new session, then past sessions of this project (only when
            a project is open). Right under the last row, so it follows the list
            and the new session appears where the button was. Clock, not a chat
            bubble — every row here is a conversation already. */}
        {!globalScope && <div className={`flex items-center justify-center gap-1 pt-1 ${collapsed ? 'flex-col' : ''}`}>
          <NewTabButton onNewTab={onNewTab} onNewCodexTab={onNewCodexTab} onNewGrokTab={onNewGrokTab} onNewAgyTab={onNewAgyTab} onNewEngineTab={onNewEngineTab} onNewOllamaTab={onNewOllamaTab} collapsed={collapsed} />
          {onOpenProjectSessions && (
            <button
              onClick={onOpenProjectSessions}
              className="flex-shrink-0 p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-md transition-colors"
              title={t('sessions.projectSessions')}
              aria-label={t('sessions.projectSessions')}
            >
              <History className="w-5 h-5" />
            </button>
          )}
        </div>}
      </div>
      {scheduling && onScheduleTask && (
        <RowSchedulePopover
          key={scheduling.tabId}
          anchor={scheduling}
          onClose={() => setScheduling(null)}
          onCreate={(params) => onScheduleTask(scheduling.tabId, params)}
        />
      )}
    </div>
  );
}
