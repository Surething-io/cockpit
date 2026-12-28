'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef , useMemo} from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectSessionsModal, ComposerSlotProvider, scheduleTarget } from '@cockpit/feature-agent';
import { FileBrowserModal } from '@cockpit/feature-explorer';
import { GitWorktreeModal } from '@cockpit/feature-explorer';
import { ConsoleView, AliasManager } from '@cockpit/feature-console';
import { ChatProvider, FileDiffViewer } from '@cockpit/feature-agent';
import type { DraftNativeModel, ToolCallInfo, ScheduleTaskParams } from '@cockpit/feature-agent';
import { diffFullscreenFor, nextFileDiffRequest, type FileDiffRequest } from './fileDiffRequest';
import { paneLayout, paneClass, maximizedTabId, isChatSurfaceActive, type PaneLayout } from './paneLayout';
import {
  SwipeableViewContainer,
  SwipeableContent,
  toast,
  type ViewType,
  type OverscrollState,
} from '@cockpit/shared-ui';
import { UseMobileButton } from './UseMobileButton';
import { PanelPortalProvider, useLayoutMode } from '@cockpit/shared-ui';
import { useTabState } from './useTabState';
import { useWindowPresence } from './useWindowPresence';
import { TabManagerTopBar } from './TabManagerTopBar';
import { TabBar } from './TabBar';
import { Maximize, Minimize } from 'lucide-react';
import { ChatPanel } from '@cockpit/feature-agent';
import { useWebSocket } from '@cockpit/shared-ui';
import { useAssistantSession, usePinnedSessions } from '@cockpit/feature-agent';
import { useScheduledTasks } from '@cockpit/feature-agent';
import { Effect } from 'effect';
import { IframeBus, Topics } from '@cockpit/effect-services';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadProjectSettings, saveProjectSettings } from '@cockpit/shared-api';
import { loadGitWorktrees } from './effect/workspaceClient';
import { loadDiffFullscreenDefault, saveDiffFullscreenDefault } from './effect/diffFullscreenPref';
import { useReportPresses } from './usePressOutside';

interface TabManagerProps {
  initialCwd?: string;
  initialSessionId?: string;
  initialBlank?: boolean;
  /** View to force on mount (from the URL). When set, it overrides the saved project view. */
  initialView?: ViewType;
  /** Project-relative file to reveal in the Explorer on mount (from the URL). */
  initialFile?: string;
  /** Terminal bubble (commandId) to reveal in the Console on mount (from the URL). */
  initialBubble?: string;
}

/**
 * The props a pane needs to describe its NEIGHBOUR to the chat inside it.
 *
 * Feeds the message footer's "send this message to the other column" button.
 * Layout is a workspace concern and Chat does not know it sits in a column, so
 * rather than pushing pane state down into the chat domain we hand each Chat
 * only the two facts it needs: who the neighbour is (an opaque tab id it can
 * address through ChatContext.sendToTab) and which side that neighbour is on
 * (so the button can point an arrow at it).
 *
 * `layout.panes` is indexed BY SIDE, so `1 - at` is the neighbour and `at === 0`
 * means this pane is the left one. Both are undefined outside split mode, which
 * is exactly what hides the button in the single-pane case.
 */
function peerProps(tabId: string, layout: PaneLayout): { peerTabId?: string; peerSide?: 'left' | 'right' } {
  if (!layout.split) return {};
  const at = layout.panes.indexOf(tabId);
  if (at === -1) return {};
  return { peerTabId: layout.panes[1 - at], peerSide: at === 0 ? 'right' : 'left' };
}

/**
 * One column of the split, plus the hover-only ✕ that closes it.
 *
 * The ✕ closes the COLUMN, not the chat: the pane is dropped, the survivor
 * takes the whole panel, and the tab stays in the bar exactly where it was.
 * Closing the session is still the tab bar's own ✕. Two different destructive
 * actions, so they live on two different controls rather than one that means
 * whichever the layout happens to be in.
 *
 * It is an overlay owned here rather than a button inside Chat's toolbar
 * because panes are a workspace concern — Chat does not know it is in a column,
 * and threading a close callback through ChatPanel → Chat → every engine's
 * toolbar row would push layout state down into the chat domain. The cost is
 * that it floats over the top-right of whatever row Chat renders there, so it
 * stays a bare icon — small, and invisible until the pane is hovered.
 *
 * Small is not enough on its own: it still drew directly on top of that row's
 * rightmost control. The row keeps clear by reserving the width instead
 * (ENGINE_OPTIONS_ROW in Chat.tsx), which means the corner group's geometry
 * here — `right-1`, up to three `w-6` buttons (maximise, ✕, and the layout
 * toggle on the corner pane), `gap-0.5` — is load bearing over there.
 * Adding, removing or resizing a control here means changing that reservation
 * in the same commit; it has already had to grow once.
 *
 * Hidden with opacity rather than `hidden`, so a keyboard Tab can still reach
 * it (display:none would take it out of the tab order entirely).
 *
 * The group is NAMED (`group/pane`), and that is load-bearing rather than
 * stylistic. Tailwind compiles a bare `group-hover:x` to
 * `.group-hover\:x:is(:where(.group):hover *)` — a descendant selector that
 * matches ANY `.group` ancestor, not the nearest one. An unnamed group on a
 * container therefore does not scope hover to that container; it seizes the
 * hover scope of everything below it. Bare `group` shipped here once and made
 * every message in the pane show its hover footer at once, because a pane is an
 * ancestor of every bubble. Every other `group` in this codebase sits on a leaf
 * row or card, where "nearest" and "any" coincide; a panel-level one must be
 * named.
 */
function PaneShell({
  tabId,
  panes,
  activePane,
  row,
  maximized,
  onFocusPane,
  onClosePane,
  onToggleMaximize,
  layoutToggle,
  children,
}: {
  tabId: string;
  panes: string[];
  activePane: number;
  row: boolean;
  maximized: boolean;
  onFocusPane: (pane: number) => void;
  onClosePane: (pane: number) => void;
  onToggleMaximize: (pane: number) => void;
  /** The single / side-by-side toggle. Passed to exactly one pane — the one
   *  whose top-right corner is the chat area's top-right corner. */
  layoutToggle?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const at = panes.indexOf(tabId);
  const split = panes.length > 1;
  // `at` indexes `panes`, while onFocusPane/onClosePane index `paneTabIds`.
  // They are the same array whenever `split` holds: the only thing that
  // narrows `panes` is an open diff column, and that leaves exactly one pane.
  // Both callbacks are wired only under `split`, so the indices always agree.
  return (
    <div
      onMouseDownCapture={split ? () => onFocusPane(at) : undefined}
      style={row && at !== -1 && !maximized ? { order: at } : undefined}
      className={`group/pane ${paneClass(tabId, panes, activePane, row, maximized)}`}
    >
      {(layoutToggle || (split && at !== -1)) && (
        <div className="absolute top-1 right-1 z-20 flex items-center gap-0.5">
          {split && at !== -1 && (
            // Both pane controls in one hover-revealed group. The reveal lives
            // on this container so the two cannot fade independently, and
            // `focus-within` replaces the per-button `focus-visible` for the
            // same reason — opacity-0 keeps them in the tab order, and a Tab
            // into either one must bring the pair into view.
            <div className="flex items-center gap-0.5 opacity-0 pointer-events-none transition-opacity focus-within:opacity-100 focus-within:pointer-events-auto group-hover/pane:opacity-100 touch:opacity-100 touch:pointer-events-auto group-hover/pane:pointer-events-auto">
              <button
                type="button"
                onClick={() => onToggleMaximize(at)}
                title={maximized ? t('chat.restorePane') : t('chat.maximizePane')}
                aria-label={maximized ? t('chat.restorePane') : t('chat.maximizePane')}
                aria-pressed={maximized}
                className="flex items-center justify-center w-6 h-6 text-muted-foreground transition-colors hover:text-foreground"
              >
                {maximized ? <Minimize className="w-3.5 h-3.5" /> : <Maximize className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onClosePane(at)}
                title={t('chat.closePane')}
                aria-label={t('chat.closePane')}
                className="flex items-center justify-center w-6 h-6 text-muted-foreground transition-colors hover:text-foreground"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}
          {/* Always visible, unlike the pair above: it is the only way into
              split mode, so it cannot hide behind a hover. */}
          {layoutToggle}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * How far the diff column trails a dismiss gesture, as a fraction of the
 * gesture's own travel. Under 1 on purpose: the action fires at 20% of the
 * window width, and moving the column the full distance would read as a drag
 * the user must complete rather than a hint that letting go will act.
 */
const DIFF_DISMISS_DAMPING = 0.5;

/** Fly-out duration. Long enough to read as motion, short enough not to sit
 *  between the user and the thing they just asked to get rid of. */
const DIFF_DISMISS_MS = 140;

export function TabManager({ initialCwd, initialSessionId, initialBlank, initialView, initialFile, initialBubble }: TabManagerProps) {
  const { t } = useTranslation();
  // activeView must be declared before useTabState, as useTabState needs it to determine unread state
  const [activeView, setActiveView] = useState<ViewType>(initialView ?? 'agent');
  // Mount node for the shared composer, published to Chat through
  // ComposerSlotProvider. State rather than a ref: the panes must re-render
  // once the node exists, or the focused Chat portals into null on first paint.
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);

  // Tab state management
  const {
    tabs,
    titlesLoading,
    activeTabId,
    activeTab,
    paneTabIds,
    activePane,
    toggleSideBySide,
    focusPane,
    closePane,
    unreadTabs,
    globalLoadingTabs,
    pageVisible,
    dragTabIndex,
    dragOverTabIndex,
    closeTab,
    closeAllTabs,
    switchTab,
    handleSelectSession,
    handleNewTab,
    handleNewCodexTab,
    handleNewEngineTab,
    handleNewGrokTab,
    handleNewAgyTab,
    handleNewOllamaTab,
    handleOpenSession,
    updateTabState,
    updateTabEngine,
    updateTabOllamaModel,
    updateTabEngineModel,
    updateTabClaudeModel,
    updateTabClaudeEffort,
    updateTabClaudeFastMode,
    updateTabClaudeThinking,
    updateTabCodexModel,
    updateTabGrokModel,
    updateTabCodexReasoningEffort,
    updateTabGrokReasoningEffort,
    updateTabAgyModel,
    updateTabAgyReasoningEffort,
    updateTabPlanMode,
    updateTabNoHistory,
    handleTabDragStart,
    handleTabDragOver,
    handleTabDrop,
    handleTabDragEnd,
  } = useTabState({ initialCwd, initialSessionId, initialBlank, activeView });



  // Pin state management
  const { isPinned, pinSession, unpinSession } = usePinnedSessions();

  // Scheduled tasks
  const { createTask: createScheduledTask } = useScheduledTasks();

  const isTabPinned = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);
    return tab?.sessionId ? isPinned(tab.sessionId) : false;
  }, [tabs, isPinned]);

  const handleTogglePin = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);
    if (!tab?.sessionId) return;
    if (isPinned(tab.sessionId)) {
      unpinSession(tab.sessionId);
    } else {
      pinSession(tab.sessionId, tab.cwd || initialCwd || '', tab.title);
    }
  }, [tabs, isPinned, pinSession, unpinSession, initialCwd]);

  // The assistant bubble's session (PDR-0007)
  const { session: assistantSession, mark: markAssistant } = useAssistantSession();
  const handleToggleAssistant = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);
    if (!tab?.sessionId) return;
    markAssistant(tab.sessionId, tab.cwd || initialCwd || '', tab.sessionId !== assistantSession?.sessionId);
  }, [tabs, initialCwd, assistantSession, markAssistant]);

  // The composer resolves draft models before they are saved to the tab on
  // its first turn. Keep that snapshot for scheduling without persisting it.
  const draftNativeModels = useRef(new Map<string, DraftNativeModel>());
  const reportDraftNativeModel = useCallback((tabId: string, model: DraftNativeModel | undefined) => {
    if (model) draftNativeModels.current.set(tabId, model);
    else draftNativeModels.current.delete(tabId);
  }, []);

  // A task created from a tab's row runs on that tab's session, engine and model.
  const handleScheduleTask = useCallback((tabId: string, params: ScheduleTaskParams) => {
    const tab = tabs.find(t => t.id === tabId);
    const cwd = tab?.cwd || initialCwd;
    if (!tab || !cwd) return false;
    const target = scheduleTarget({ ...tab, cwd, tabId }, draftNativeModels.current.get(tabId));
    if (!target) {
      toast(t('chat.scheduleModelNotReady', { defaultValue: 'The model is not ready. Wait for it to load or choose a model in the chat.' }), 'info');
      return false;
    }
    void createScheduledTask({ ...params, ...target });
  }, [tabs, initialCwd, createScheduledTask, t]);

  // UI state
  const [isProjectSessionsOpen, setIsProjectSessionsOpen] = useState(false);
  const [isWorktreeOpen, setIsWorktreeOpen] = useState(false);
  const [isAliasManagerOpen, setIsAliasManagerOpen] = useState(false);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [fileBrowserInitialTab, setFileBrowserInitialTab] = useState<'tree' | 'recent' | 'status' | 'history'>('tree');
  const [tabSwitchTrigger, setTabSwitchTrigger] = useState(0);
  const [fileBrowserSearchQuery, setFileBrowserSearchQuery] = useState<string | null>(null);
  const [searchQueryTrigger, setSearchQueryTrigger] = useState(0);
  // Seeded from the URL when the frame was opened onto a specific file, so the
  // reveal happens on first paint instead of racing a post-mount message.
  const [fileOpenRequest, setFileOpenRequest] = useState<{ path: string; lineNumber?: number; nonce: number } | null>(
    initialFile ? { path: initialFile, nonce: 0 } : null,
  );
  // Same idea for the Console: seeded from the URL, bumped by FOCUS_CONSOLE_BUBBLE.
  const [focusBubble, setFocusBubble] = useState<{ commandId: string; nonce: number } | null>(
    initialBubble ? { commandId: initialBubble, nonce: 0 } : null,
  );
  // The window-message listener is registered once per tab set; reaching the
  // reveal handler through a ref keeps its identity out of that effect's deps.
  const handleOpenFileLinkRef = useRef<(target: { path: string; lineNumber?: number }) => void>(() => {});
  // Message-level "view all file changes": a column in the RIGHT HALF of the
  // agent panel, beside the chat that opened it. Null = not showing.
  //
  // It used to overlay the FileBrowser on panel 2, which meant every viewing of
  // a diff swiped the chat you were reading off screen — the one thing you want
  // beside a diff is the turn that produced it.
  const [fileDiffRequest, setFileDiffRequest] = useState<FileDiffRequest | null>(null);

  // A diff column and a second chat pane are the same right half of the panel,
  // so they are mutually exclusive — derived in paneLayout, enforced nowhere.
  const diffOpen = fileDiffRequest !== null;
  // A phone-width window shows one chat; the split comes back when it widens.
  const compact = useLayoutMode() === 'compact';
  const layout = useMemo(
    () => paneLayout(paneTabIds, activePane, activeTabId, diffOpen, compact),
    [paneTabIds, activePane, activeTabId, diffOpen, compact],
  );
  // Forced chat refresh signal: bumped when a SWITCH_SESSION jump targets a session whose
  // tab already exists. Activating an already-active tab produces no isActive rising edge
  // in Chat, so without this a jump from the scheduled-tasks / recent / pinned panels would
  // never re-fetch messages appended externally (e.g. a scheduled-task run).
  const [sessionRefresh, setSessionRefresh] = useState<{ sessionId: string; nonce: number } | null>(null);
  const [projectNumber, setProjectNumber] = useState<number | undefined>();

  useEffect(() => {
    // The parent's initial visibility message may precede this frame's listener.
    // Request the current number explicitly so project badges never depend on mount timing.
    window.parent.postMessage({ type: 'GET_PROJECT_NUMBER', cwd: initialCwd }, '*');
  }, [initialCwd]);

  // Restore activeView from project-settings. Skip when the URL forced a view
  // (initialView): a "jump into a session" open must land on the requested view
  // rather than whatever view this project was last left on.
  useEffect(() => {
    if (!initialCwd || initialView) return;
    BrowserRuntime.runPromiseExit(loadProjectSettings(initialCwd)).then((exit) => {
      if (exit._tag === 'Success') {
        const settings = exit.value.settings as { activeView?: ViewType } | undefined;
        if (settings?.activeView) setActiveView(settings.activeView);
      }
    });
  }, [initialCwd, initialView]);

  // Screenshot state: auto-switch to console view + top banner + restore after screenshot completes
  const [screenshotActive, setScreenshotActive] = useState(false);
  const preScreenshotViewRef = useRef<ViewType | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      const { active } = (e as CustomEvent).detail;
      if (active) {
        // Screenshot started: save current view and switch to console
        preScreenshotViewRef.current = activeView;
        setActiveView('console');
        setScreenshotActive(true);
      } else {
        // Screenshot finished: restore previous view
        setScreenshotActive(false);
        if (preScreenshotViewRef.current && preScreenshotViewRef.current !== 'console') {
          setActiveView(preScreenshotViewRef.current);
        }
        preScreenshotViewRef.current = null;
      }
    };
    window.addEventListener('cockpit-screenshot-state', handler);
    return () => window.removeEventListener('cockpit-screenshot-state', handler);
  }, [activeView]);

  // Persist activeView on panel switch
  const handleViewChange = useCallback((view: ViewType) => {
    setActiveView(view);
    if (!initialCwd) return;
    BrowserRuntime.runFork(
      saveProjectSettings({ cwd: initialCwd, settings: { activeView: view } }).pipe(
        Effect.orElse(() => Effect.void)
      )
    );
  }, [initialCwd]);

  // Tell the workspace which panel shows, however it came to (a swipe, the URL,
  // the restored setting). v2: publish via IframeBus, which emits both formats.
  useEffect(() => {
    if (!initialCwd) return;
    BrowserRuntime.runFork(
      Effect.flatMap(IframeBus, (bus) =>
        bus.publish(Topics.ViewChange, { cwd: initialCwd, view: activeView })
      )
    );
  }, [initialCwd, activeView]);

  // Opened on its own (a session link), this page is the window the user is in.
  useWindowPresence(() => (initialCwd ? { cwd: initialCwd, sessionId: activeTab?.sessionId ?? null, view: activeView } : null));

  // Swipe to the console panel when another panel asks to open a browser bubble
  // there (chat HTML preview's "open in Console" button). ConsoleView is always
  // mounted and creates the bubble off the same window event; here we just make
  // the console panel visible.
  useEffect(() => {
    const handler = () => handleViewChange('console');
    window.addEventListener('console-open-browser', handler);
    return () => window.removeEventListener('console-open-browser', handler);
  }, [handleViewChange]);

  // Load Git repository info (branch)
  const loadGitInfo = useCallback(async () => {
    if (!initialCwd) return;
    const exit = await BrowserRuntime.runPromiseExit(loadGitWorktrees(initialCwd));
    if (exit._tag === 'Success') {
      const data = exit.value as {
        isGitRepo?: boolean;
        worktrees?: Array<{ path: string; branch: string }>;
      };
      setIsGitRepo(!!data.isGitRepo);
      if (data.isGitRepo && data.worktrees && data.worktrees.length > 0) {
        const currentWorktree = data.worktrees.find((w) => w.path === initialCwd);
        if (currentWorktree) {
          setCurrentBranch(currentWorktree.branch);
        }
      }
    } else {
      console.error('Failed to load git info:', exit.cause);
    }
  }, [initialCwd]);

  useEffect(() => { queueMicrotask(() => loadGitInfo()); }, [loadGitInfo]);

  // Listen for git change events and update branch name in real time
  const handleWatchMessage = useCallback((msg: unknown) => {
    // `/ws/watch` carries more than file events (e.g. `graphProgress`, whose
    // `data` is an object) — guard the shape instead of assuming an array.
    const { data } = msg as { type: string; data: unknown };
    if (Array.isArray(data) && data.some((e: { type?: string }) => e.type === 'git')) {
      loadGitInfo();
    }
  }, [loadGitInfo]);

  useWebSocket({
    url: `/ws/watch?cwd=${encodeURIComponent(initialCwd || '')}`,
    onMessage: handleWatchMessage,
    // Catch up on a branch switch missed while the socket was down or paused.
    onOpen: loadGitInfo,
    // Paused while this project is hidden: each open socket keeps a recursive
    // file watch on the whole project (ADR-0004).
    enabled: !!initialCwd && pageVisible,
  });

  // Keyboard shortcuts: Cmd+1/2/3 to switch views;
  // also globally swallow Cmd+S so the browser's "Save Page As..." never leaks
  // through on panels without an active editor. When a CodeViewer/FileEditorModal
  // is mounted, it registers its own document-level listener and still receives
  // the event to actually save.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (e.key === '1') {
          e.preventDefault();
          handleViewChange('agent');
        } else if (e.key === '2') {
          e.preventDefault();
          handleViewChange('explorer');
        } else if (e.key === '3') {
          e.preventDefault();
          handleViewChange('console');
        } else if (e.key === 's') {
          // no-op: prevent browser "Save Page As..." default.
          // Editors (CodeViewer/FileEditorModal) handle Cmd+S themselves when open.
          e.preventDefault();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useReportPresses();

  // Push this frame's tab order up on every change (open / close / drag reorder).
  // The parent's sidebar numbers its session badges from this; polling on demand
  // would leave them stale for as long as a drag goes unnoticed, and state.json
  // cannot substitute (its session list is merged as a union, stored order first,
  // so a pure reorder round-trips unchanged).
  useEffect(() => {
    if (!initialCwd || window.parent === window) return;
    window.parent.postMessage({
      type: 'SESSION_NUMBERS',
      cwd: initialCwd,
      sessionIds: tabs.map((tab) => tab.sessionId ?? null),
    }, '*');
  }, [initialCwd, tabs]);

  // Tabs whose composer holds an unsent draft. Kept in a ref so typing never
  // re-renders the tab tree; only the project-level flip below is state.
  const draftTabIdsRef = useRef<Set<string>>(new Set());
  const [hasDraft, setHasDraft] = useState(false);
  const handleDraftChange = useCallback((tabId: string, tabHasDraft: boolean) => {
    const ids = draftTabIdsRef.current;
    if (tabHasDraft) ids.add(tabId);
    else ids.delete(tabId);
    setHasDraft(ids.size > 0);
  }, []);

  // Push draft presence up so the sidebar can mark this project. Also fires on
  // mount, which clears a stale flag left by a previous frame for this cwd.
  useEffect(() => {
    if (!initialCwd || window.parent === window) return;
    window.parent.postMessage({ type: 'PROJECT_DRAFT', cwd: initialCwd, hasDraft }, '*');
  }, [initialCwd, hasDraft]);

  // Listen for messages from the parent window (used by Workspace to switch sessions)
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'PROJECT_NUMBER' && typeof event.data?.projectNumber === 'number') {
        setProjectNumber(event.data.projectNumber);
        return;
      }
      if (event.data?.type === 'IFRAME_VISIBILITY' && typeof event.data?.projectNumber === 'number') {
        setProjectNumber(event.data.projectNumber);
      }
      if (event.data?.type === 'GET_SESSION_NUMBERS' && event.data?.requestId && initialCwd) {
        // Cross-iframe request/reply: the parent cannot observe this frame's live
        // tab order through the app-level topic bus.
        window.parent.postMessage({
          type: 'SESSION_NUMBERS',
          requestId: event.data.requestId,
          cwd: initialCwd,
          sessionIds: tabs.map((tab) => tab.sessionId ?? null),
        }, '*');
        return;
      }
      if (event.data?.type === 'SWITCH_SESSION') {
        const { sessionId, switchToAgent } = event.data;
        if (sessionId) {
          handleSelectSession(sessionId);
          // When navigating from sidebar (recent/pinned sessions/scheduled tasks), auto-switch to Agent view
          if (switchToAgent) {
            handleViewChange('agent');
          }
          const targetTab = tabs.find(t => t.sessionId === sessionId);
          // Existing tab (possibly already active → no rising edge): force Chat to
          // re-fetch the latest messages from disk. New tabs load history in full anyway.
          if (targetTab) {
            setSessionRefresh(prev => ({ sessionId, nonce: (prev?.nonce ?? 0) + 1 }));
          }

        }
      }
      // Reveal a file in the Explorer — the Bots panel opening a BOT.md in a
      // project that is already mounted (a fresh frame gets it from the URL).
      if (event.data?.type === 'OPEN_FILE' && typeof event.data?.path === 'string') {
        handleOpenFileLinkRef.current({ path: event.data.path });
      }
      // Reveal a terminal bubble — the sidebar's running-terminals board.
      if (event.data?.type === 'FOCUS_CONSOLE_BUBBLE' && typeof event.data?.commandId === 'string') {
        handleViewChange('console');
        setFocusBubble((prev) => ({ commandId: event.data.commandId, nonce: (prev?.nonce ?? 0) + 1 }));
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [handleSelectSession, handleViewChange, initialCwd, tabs]);

  // Open the Git Status view
  const handleShowGitStatus = useCallback(() => {
    setFileBrowserInitialTab('status');
    setTabSwitchTrigger(n => n + 1);
    handleViewChange('explorer');
  }, [handleViewChange]);

  // Project-wide content search (triggered from Chat)
  const handleContentSearch = useCallback((query: string) => {
    setFileBrowserSearchQuery(query);
    setSearchQueryTrigger(n => n + 1);
    handleViewChange('explorer');
  }, [handleViewChange]);

  // Stable onClose for the (memoized) Explorer panel so a chat-tab/session switch
  // — which re-renders TabManager — doesn't re-render the whole FileBrowser subtree.
  const handleExplorerClose = useCallback(() => handleViewChange('agent'), [handleViewChange]);

  // Whether the diff column is currently taking the whole pane row instead of
  // half of it. Deliberately NOT a third case in paneLayout: full-width is done
  // by lifting the diff column out of the flex row (`absolute inset-0`) rather
  // than by shrinking the panes to none, so the panes never move. Nothing about
  // this reaches the layout model — the new state stays inside the one element
  // whose geometry it describes.
  //
  // Not collapsing the panes is what makes it safe as well as simple. Hiding a
  // live chat that Chat still believes is active is a state this app has never
  // been in, and Chat's `isActive` carries known scroll behaviour for hidden
  // tabs; covering the panes leaves them laid out exactly as they were.
  //
  // Derived, not stored: see `diffFullscreenFor` for why the first commit of an
  // open diff must already have its final geometry. `override` holds only this
  // viewing's expand/collapse press; null means "follow the default".
  const [diffFullscreenOverride, setDiffFullscreenOverride] = useState<boolean | null>(null);
  // What a freshly opened diff starts as. The expand button is per-viewing — a
  // one-off widen does NOT carry over to the next FileDiff click — while this
  // is the explicit, remembered choice of where a diff opens. Two controls, so
  // that a passing "let me see this one wider" never silently becomes the
  // default.
  //
  // Read lazily: the viewer (the only thing that renders it) is closed on first
  // render, so a server/client difference here cannot reach the markup.
  const [diffFullscreenDefault, setDiffFullscreenDefault] = useState(() =>
    BrowserRuntime.runSync(loadDiffFullscreenDefault().pipe(Effect.catchAll(() => Effect.succeed(false)))),
  );
  const diffFullscreenDefaultRef = useRef(diffFullscreenDefault);
  diffFullscreenDefaultRef.current = diffFullscreenDefault;
  const diffFullscreen = diffFullscreenFor(diffOpen, diffFullscreenOverride, diffFullscreenDefault);
  //
  // Clear the per-viewing press on the close EDGE rather than inside the close
  // handler: that would encode "there is currently one path each way", not
  // "any close clears this". The pane maximise below already had to learn that
  // difference the expensive way. Only the override is reset here — the
  // geometry itself never waits on an effect.
  useLayoutEffect(() => {
    if (!diffOpen) setDiffFullscreenOverride(null);
  }, [diffOpen]);

  // Whether a pane is blown up to cover the row. WHICH pane is not stored —
  // `maximizedTabId` derives it from the focus, so the two cannot disagree.
  // See that function for the bug this shape exists to make unrepresentable.
  const [maximized, setMaximized] = useState(false);
  //
  // Two mechanisms, two jobs. The gate inside `maximizedTabId` keeps the DERIVED
  // value honest in the very frame the split disappears; the effect keeps the
  // STATE from going stale afterwards. The diff column above needs only the
  // effect, because its whole subtree is already gated on `fileDiffRequest`
  // being non-null — a stale `true` there cannot render anything.
  const maximizedTab = maximizedTabId(layout, maximized);
  useEffect(() => {
    if (!layout.split) setMaximized(false);
  }, [layout.split]);

  // Focus follows, always. The shared composer belongs to the FOCUSED pane, so
  // blowing up a pane you are not focused on would leave you reading one column
  // and typing into the one it just covered.
  //
  // A plain toggle is unambiguous here: the button only exists on a pane that
  // is on screen, and while maximised the only pane on screen is the focused
  // one — so there is no "maximise the OTHER pane" press to disambiguate.
  const handleToggleMaximizePane = useCallback((pane: number) => {
    setMaximized((m) => !m);
    focusPane(pane);
  }, [focusPane]);
  const handleToggleDiffFullscreen = useCallback(
    () => setDiffFullscreenOverride((o) => !(o ?? diffFullscreenDefaultRef.current)),
    [],
  );
  // Flipping the default also applies it to the diff on screen: the switch
  // reads as "full or half", so its effect should be visible when pressed.
  // Dropping the override is what does that — the viewer follows the default.
  const handleToggleDiffFullscreenDefault = useCallback(() => {
    const next = !diffFullscreenDefaultRef.current;
    setDiffFullscreenDefault(next);
    setDiffFullscreenOverride(null);
    BrowserRuntime.runSync(saveDiffFullscreenDefault(next).pipe(Effect.catchAll(() => Effect.void)));
  }, []);

  // Closing is just this: `diffFullscreen` is derived from it, and the effect
  // above clears this viewing's press.
  const handleCloseFileDiff = useCallback(() => setFileDiffRequest(null), []);

  // Swipe right on the diff column to dismiss it.
  //
  // The agent view is the FIRST of the three, so a rightward swipe there has
  // never had a view to go to — the switcher clamped that travel to zero and
  // threw it away. Spending it on "close the thing covering this column" adds
  // a gesture without taking one: nothing else could have fired.
  //
  // The column is animated by writing to its style directly, NOT through
  // state. This runs once per wheel tick, and all three views plus every chat
  // tab stay mounted, so a render per frame would drag the whole tree through
  // reconciliation for an animation that touches one element (CLAUDE.md,
  // React Performance Conventions).
  //
  // Scoped to the column by `contains`: the overscroll is reported for the
  // whole agent view, chat pane included, and dismissing a column the user
  // was not touching would read as the app losing it. Note the gesture never
  // reaches us over a code pane that overflows sideways — the switcher leaves
  // any horizontal scroller its gestures outright, so the swipe scrolls the
  // pane instead. Over a wide diff, dismiss from the file tree or the header,
  // or use the ✕.
  const diffColumnRef = useRef<HTMLDivElement>(null);
  const handleOverscroll = useCallback((s: OverscrollState) => {
    const el = diffColumnRef.current;
    if (!el) return;
    // Positive offset = rightward. Anything else is not this gesture.
    const ours = s.offset > 0 && s.target !== null && el.contains(s.target);

    if (s.phase === 'move') {
      if (!ours) return;
      // Damped: the action fires at 20% of the window, and tracking the
      // gesture 1:1 over that distance would read as a drag the user has to
      // complete rather than a hint that letting go will do something.
      const travel = Math.min(s.offset * DIFF_DISMISS_DAMPING, el.offsetWidth);
      el.style.transition = 'none';
      el.style.transform = `translateX(${travel}px)`;
      return;
    }

    // Release. Settling runs even when the gesture was not ours, so a stray
    // move can never leave the column parked off-centre.
    if (ours && s.triggered) {
      el.style.transition = `transform ${DIFF_DISMISS_MS}ms ease-out, opacity ${DIFF_DISMISS_MS}ms ease-out`;
      el.style.transform = 'translateX(100%)';
      el.style.opacity = '0';
      // Unmount after it has left, so the column is never seen to vanish
      // mid-flight. Worst case the timer outlives the column and closing a
      // already-closed diff is a no-op.
      window.setTimeout(handleCloseFileDiff, DIFF_DISMISS_MS);
    } else {
      el.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)';
      el.style.transform = '';
    }
  }, [handleCloseFileDiff]);

  // Clear any leftover gesture styling when a different diff opens. React
  // reuses the column element, so a fly-out that somehow did not unmount
  // would otherwise hand the next diff an invisible, off-screen column.
  useEffect(() => {
    const el = diffColumnRef.current;
    if (!el) return;
    el.style.transition = '';
    el.style.transform = '';
    el.style.opacity = '';
  }, [fileDiffRequest]);

  // The tab bar's layout button restores your layout before it toggles it.
  // With a diff column open the split is only hidden, so pressing the button
  // would otherwise rearrange something off screen and look like it did
  // nothing. First press closes the diff and hands back whatever was
  // underneath; the next press toggles that.
  //
  // diffOpen is read through a ref so this callback's identity stays stable
  // across every open/close (React performance conventions, CLAUDE.md).
  // A maximised pane hides the split the same way, and gets the same treatment
  // and the same order: restore what is covering the layout, THEN toggle it.
  const diffOpenRef = useRef(diffOpen);
  useEffect(() => { diffOpenRef.current = diffOpen; }, [diffOpen]);
  const maximizedRef = useRef(maximizedTab);
  useEffect(() => { maximizedRef.current = maximizedTab; }, [maximizedTab]);
  const handleToggleLayout = useCallback(() => {
    if (diffOpenRef.current) {
      handleCloseFileDiff();
      return;
    }
    if (maximizedRef.current !== null) {
      setMaximized(false);
      return;
    }
    toggleSideBySide();
  }, [toggleSideBySide, handleCloseFileDiff]);

  // Single / side-by-side toggle, at the chat area's top-right corner. It goes
  // to the pane that owns that corner: the maximised one if any, else the
  // right-most (panes are laid out left→right by index). Memoised so the one
  // pane that gets it keeps one element identity between unrelated renders.
  const layoutCornerTabId = maximizedTab ?? layout.panes[layout.panes.length - 1];
  const layoutToggle = useMemo(() => {
    // No split to toggle into in a compact window (see paneLayout).
    if (compact) return null;
    const label = layout.split ? t('chat.singlePane') : t('chat.splitPane');
    return (
      <button
        type="button"
        onClick={handleToggleLayout}
        title={label}
        aria-label={label}
        aria-pressed={layout.split}
        className="flex items-center justify-center w-6 h-6 rounded text-muted-foreground transition-colors hover:text-foreground hover:bg-hover"
      >
        {/* The icon shows the layout you will GET, not the one you are in. */}
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <rect x="3" y="4" width="18" height="16" rx="2" strokeWidth={2} />
          {!layout.split && <path strokeWidth={2} d="M12 4v16" />}
        </svg>
      </button>
    );
  }, [compact, layout.split, handleToggleLayout, t]);

  // Message "view all file changes": open the diff column and assert the agent
  // panel, which is where that column lives. Re-firing with a new message just
  // replaces its content.
  //
  // `live` = the source message is still streaming and just appended a tool
  // call; it refreshes the column in place (no swipe) and is dropped unless
  // that message is the one on screen. See fileDiffRequest.ts.
  const handleShowFileDiff = useCallback((messageId: string, toolCalls: ToolCallInfo[], cwd?: string, sessionId?: string, live?: boolean) => {
    setFileDiffRequest((prev) => nextFileDiffRequest(prev, { messageId, toolCalls, cwd, sessionId }, live === true));
    if (!live) handleViewChange('agent');
  }, [handleViewChange]);

  const handleOpenFileLink = useCallback((target: { path: string; lineNumber?: number }) => {
    setFileOpenRequest({ ...target, nonce: Date.now() });
    handleViewChange('explorer');
  }, [handleViewChange]);

  useEffect(() => {
    handleOpenFileLinkRef.current = handleOpenFileLink;
  }, [handleOpenFileLink]);

  // Nothing dismisses the diff column on the user's behalf any more. Every rule
  // that used to — a FileBrowser-driving command, a search fired from inside the
  // diff, a file link — existed because the diff overlaid the FileBrowser and
  // would have hidden what those commands went to show. On its own column it
  // occludes nothing, so a git-status or a search now swipes to the Explorer and
  // leaves the diff where the user put it, still there when they swipe back.

  // Open note
  const handleOpenNote = useCallback(() => {
    if (!initialCwd) return;
    BrowserRuntime.runFork(
      Effect.flatMap(IframeBus, (bus) =>
        bus.publish(Topics.OpenNote, { cwd: initialCwd })
      )
    );
  }, [initialCwd]);

  return (
    <ChatProvider>
    <SwipeableViewContainer activeView={activeView} onViewChange={handleViewChange} onOverscroll={handleOverscroll}>
    <div className="flex h-dvh bg-card">
      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar - always visible */}
        <TabManagerTopBar
          initialCwd={initialCwd}
          activeTab={activeTab}
          isGitRepo={isGitRepo}
          currentBranch={currentBranch}
          onOpenWorktree={() => setIsWorktreeOpen(true)}
          onOpenAliasManager={() => setIsAliasManagerOpen(true)}
          onBranchSwitched={loadGitInfo}
        />

        {/* Screenshot in progress banner */}
        {screenshotActive && (
          <div className="flex items-center justify-center gap-2 py-1 bg-brand/15 text-brand text-xs font-medium border-b border-brand/20">
            <span className="animate-pulse">●</span>
            {t('console.screenshotting')}
          </div>
        )}

        {/* Content area - switches based on activeView (swipe effect) */}
        {initialCwd ? (
          <SwipeableContent>
            {/* AGENT view: open-session list (left) + Chat (right) */}
            <div className="w-1/3 h-full flex flex-col overflow-hidden">
              <PanelPortalProvider>
                <div className="w-full h-full flex">
                  <TabBar
                    tabs={tabs}
                    titlesLoading={titlesLoading}
                    selectedTabId={activeTabId}
                    visibleTabIds={paneTabIds}
                    unreadTabs={unreadTabs}
                    globalLoadingTabs={globalLoadingTabs}
                    dragTabIndex={dragTabIndex}
                    dragOverTabIndex={dragOverTabIndex}
                    isPinned={isTabPinned}
                    onTogglePin={handleTogglePin}
                    onScheduleTask={handleScheduleTask}
                    assistantSessionId={assistantSession?.sessionId}
                    onToggleAssistant={handleToggleAssistant}
                    onSwitchTab={switchTab}
                    onCloseTab={closeTab}
                    onCloseAllTabs={closeAllTabs}
                    onNewTab={handleNewTab}
                    onNewCodexTab={handleNewCodexTab}
                    onNewEngineTab={handleNewEngineTab}
                    onNewGrokTab={handleNewGrokTab}
                    onNewAgyTab={handleNewAgyTab}
                    onNewOllamaTab={handleNewOllamaTab}
                    onOpenProjectSessions={() => setIsProjectSessionsOpen(true)}
                    onDragStart={handleTabDragStart}
                    onDragOver={handleTabDragOver}
                    onDrop={handleTabDrop}
                    onDragEnd={handleTabDragEnd}
                  />
                  <div className="flex-1 min-w-0 h-full flex flex-col">
                  <ComposerSlotProvider value={layout.split ? composerSlot : null}>
                  <div className={`flex-1 overflow-hidden relative ${layout.row ? 'flex' : ''}`}>
                    {tabs.map((tab) => (
                      <PaneShell
                        key={tab.id}
                        tabId={tab.id}
                        panes={layout.panes}
                        activePane={layout.activePane}
                        row={layout.row}
                        maximized={maximizedTab === tab.id}
                        layoutToggle={tab.id === layoutCornerTabId ? layoutToggle : undefined}
                        onFocusPane={focusPane}
                        onClosePane={closePane}
                        onToggleMaximize={handleToggleMaximizePane}
                      >
                        <ChatPanel
                          tabId={tab.id}
                          {...peerProps(tab.id, layout)}
                          cwd={tab.cwd}
                          sessionId={tab.sessionId}
                          engine={tab.engine}
                          onEngineChange={updateTabEngine}
                          ollamaModel={tab.ollamaModel}
                          onOllamaModelChange={updateTabOllamaModel}
                          engineModels={tab.engineModels}
                          onEngineModelChange={updateTabEngineModel}
                          claudeModel={tab.claudeModel}
                          onClaudeModelChange={updateTabClaudeModel}
                          claudeEffort={tab.claudeEffort}
                          onClaudeEffortChange={updateTabClaudeEffort}
                          claudeFastMode={tab.claudeFastMode}
                          onClaudeFastModeChange={updateTabClaudeFastMode}
                          claudeThinking={tab.claudeThinking}
                          onClaudeThinkingChange={updateTabClaudeThinking}
                          codexModel={tab.codexModel}
                          grokModel={tab.grokModel}
                          onCodexModelChange={updateTabCodexModel}
                          onGrokModelChange={updateTabGrokModel}
                          codexReasoningEffort={tab.codexReasoningEffort}
                          grokReasoningEffort={tab.grokReasoningEffort}
                          onCodexReasoningEffortChange={updateTabCodexReasoningEffort}
                          onGrokReasoningEffortChange={updateTabGrokReasoningEffort}
                          agyModel={tab.agyModel}
                          onAgyModelChange={updateTabAgyModel}
                          agyReasoningEffort={tab.agyReasoningEffort}
                          onAgyReasoningEffortChange={updateTabAgyReasoningEffort}
                          planMode={tab.planMode}
                          onPlanModeChange={updateTabPlanMode}
                          noHistory={tab.noHistory}
                          onNoHistoryChange={updateTabNoHistory}
                          isActive={isChatSurfaceActive(tab.id, layout.activeTabs, activeView === 'agent', pageVisible)}
                          isVisible={isChatSurfaceActive(tab.id, layout.panes, activeView === 'agent' && !diffFullscreen, pageVisible) && (!maximizedTab || maximizedTab === tab.id)}
                          isFocused={tab.id === activeTabId}
                          refreshSignal={sessionRefresh}
                          onDraftChange={handleDraftChange}
                          onDraftNativeModelChange={reportDraftNativeModel}
                          onStateChange={updateTabState}
                          onShowGitStatus={handleShowGitStatus}
                          onContentSearch={handleContentSearch}
                          onShowFileDiff={handleShowFileDiff}
                          onOpenFileLink={handleOpenFileLink}
                          onOpenNote={handleOpenNote}
                          onOpenSession={handleOpenSession}
                        />
                      </PaneShell>
                    ))}
                    {/* The diff column: right half of the agent panel, beside the
                        chat that opened it. Its `order` is past every pane's, so
                        it is always the rightmost column no matter which pane
                        survived — panes and this share one flex row, and DOM
                        position is not what decides sides here (see paneClass). */}
                    {fileDiffRequest && (
                      <div
                        ref={diffColumnRef}
                        // Scope marker for the swipe-right-to-dismiss gesture
                        // (see handleOverscroll).
                        data-diff-column=""
                        className={
                          diffFullscreen
                            // Covers the pane row and nothing above it: the tab
                            // bar stays reachable, so the way out is never the
                            // only button on screen. `bg-card` because the
                            // viewer's root is rounded and the panes are still
                            // laid out underneath, showing through the corners.
                            //
                            // z-30 has one job: beat PaneShell's close-column ✕
                            // at z-20. `position: relative` with no z-index does
                            // not open a stacking context, so that ✕ competes
                            // directly with this element rather than being
                            // trapped inside its own pane. It stays below the
                            // z-50 popover tier, which is not in this row.
                            ? 'absolute inset-0 z-30 bg-card'
                            : 'h-full flex-1 min-w-0 border-l border-border'
                        }
                        style={diffFullscreen ? undefined : { order: layout.diffOrder }}
                      >
                        <FileDiffViewer
                          // Switching to a different message must reset the viewer
                          // (first commit / first file, or empty state). Key on the
                          // MESSAGE, not its tool-call ids: a streaming message keeps
                          // appending calls, and remounting on each one would throw
                          // away the selected commit / file / scroll position.
                          key={fileDiffRequest.messageId}
                          toolCalls={fileDiffRequest.toolCalls}
                          cwd={fileDiffRequest.cwd}
                          sessionId={fileDiffRequest.sessionId}
                          onClose={handleCloseFileDiff}
                          onContentSearch={handleContentSearch}
                          fullscreen={diffFullscreen}
                          onToggleFullscreen={handleToggleDiffFullscreen}
                          fullscreenByDefault={diffFullscreenDefault}
                          onToggleFullscreenByDefault={handleToggleDiffFullscreenDefault}
                        />
                      </div>
                    )}
                  </div>
                  </ComposerSlotProvider>
                  {/* Shared composer. Sits BELOW both panes so neither pane spends
                      column height on it and their token bars stay on one line; the
                      focused Chat portals into it (see ComposerSlot). */}
                  {layout.split && <div ref={setComposerSlot} className="flex-shrink-0" />}
                  </div>
                </div>
              </PanelPortalProvider>
            </div>

            {/* EXPLORER view: FileBrowser (+ optional message file-diff overlay) */}
            <div className="w-1/3 h-full overflow-hidden relative">
              <PanelPortalProvider>
                <FileBrowserModal
                  onClose={handleExplorerClose}
                  cwd={initialCwd}
                  initialTab={fileBrowserInitialTab}
                  tabSwitchTrigger={tabSwitchTrigger}
                  initialSearchQuery={fileBrowserSearchQuery}
                  searchQueryTrigger={searchQueryTrigger}
                  fileOpenRequest={fileOpenRequest}
                />
              </PanelPortalProvider>
            </div>

            {/* CONSOLE view: command execution + browser */}
            <div className="w-1/3 h-full overflow-hidden">
              <PanelPortalProvider>
                <ConsoleView cwd={initialCwd} tabId="default" onOpenNote={handleOpenNote} focusBubble={focusBubble} isActive={activeView === 'console'} />
              </PanelPortalProvider>
            </div>
          </SwipeableContent>
        ) : (
          /* When no cwd is set, only show the open-session list + Chat */
          <div className="flex-1 flex overflow-hidden">
            <TabBar
              tabs={tabs}
              titlesLoading={titlesLoading}
              selectedTabId={activeTabId}
              visibleTabIds={paneTabIds}
              unreadTabs={unreadTabs}
              globalLoadingTabs={globalLoadingTabs}
              dragTabIndex={dragTabIndex}
              dragOverTabIndex={dragOverTabIndex}
              isPinned={isTabPinned}
              onTogglePin={handleTogglePin}
              onScheduleTask={handleScheduleTask}
              assistantSessionId={assistantSession?.sessionId}
              onToggleAssistant={handleToggleAssistant}
              onSwitchTab={switchTab}
              onCloseTab={closeTab}
              onCloseAllTabs={closeAllTabs}
              onNewTab={handleNewTab}
              onNewCodexTab={handleNewCodexTab}
              onNewEngineTab={handleNewEngineTab}
              onNewGrokTab={handleNewGrokTab}
              onNewAgyTab={handleNewAgyTab}
              onDragStart={handleTabDragStart}
              onDragOver={handleTabDragOver}
              onDrop={handleTabDrop}
              onDragEnd={handleTabDragEnd}
            />
            <div className="flex-1 min-w-0 h-full flex flex-col">
            <ComposerSlotProvider value={layout.split ? composerSlot : null}>
            <div className={`flex-1 overflow-hidden relative ${layout.row ? 'flex' : ''}`}>
              {tabs.map((tab) => (
                <PaneShell
                  key={tab.id}
                  tabId={tab.id}
                  panes={layout.panes}
                  activePane={layout.activePane}
                  row={layout.row}
                  maximized={maximizedTab === tab.id}
                  layoutToggle={tab.id === layoutCornerTabId ? layoutToggle : undefined}
                  onFocusPane={focusPane}
                  onClosePane={closePane}
                  onToggleMaximize={handleToggleMaximizePane}
                >
                  <ChatPanel
                    tabId={tab.id}
                    {...peerProps(tab.id, layout)}
                    cwd={tab.cwd}
                    sessionId={tab.sessionId}
                    engine={tab.engine}
                    onEngineChange={updateTabEngine}
                    ollamaModel={tab.ollamaModel}
                    onOllamaModelChange={updateTabOllamaModel}
                    engineModels={tab.engineModels}
                    onEngineModelChange={updateTabEngineModel}
                    claudeModel={tab.claudeModel}
                    onClaudeModelChange={updateTabClaudeModel}
                    claudeEffort={tab.claudeEffort}
                    onClaudeEffortChange={updateTabClaudeEffort}
                    claudeFastMode={tab.claudeFastMode}
                    onClaudeFastModeChange={updateTabClaudeFastMode}
                    claudeThinking={tab.claudeThinking}
                    onClaudeThinkingChange={updateTabClaudeThinking}
                    codexModel={tab.codexModel}
                    grokModel={tab.grokModel}
                    onCodexModelChange={updateTabCodexModel}
                    onGrokModelChange={updateTabGrokModel}
                    codexReasoningEffort={tab.codexReasoningEffort}
                    grokReasoningEffort={tab.grokReasoningEffort}
                    onCodexReasoningEffortChange={updateTabCodexReasoningEffort}
                    onGrokReasoningEffortChange={updateTabGrokReasoningEffort}
                    agyModel={tab.agyModel}
                    onAgyModelChange={updateTabAgyModel}
                    agyReasoningEffort={tab.agyReasoningEffort}
                    onAgyReasoningEffortChange={updateTabAgyReasoningEffort}
                    planMode={tab.planMode}
                    onPlanModeChange={updateTabPlanMode}
                    noHistory={tab.noHistory}
                    onNoHistoryChange={updateTabNoHistory}
                    isActive={isChatSurfaceActive(tab.id, layout.activeTabs, true, pageVisible)}
                    isVisible={isChatSurfaceActive(tab.id, layout.panes, !diffFullscreen, pageVisible) && (!maximizedTab || maximizedTab === tab.id)}
                    isFocused={tab.id === activeTabId}
                    refreshSignal={sessionRefresh}
                    onDraftChange={handleDraftChange}
                    onDraftNativeModelChange={reportDraftNativeModel}
                    onStateChange={updateTabState}
                    onOpenSession={handleOpenSession}
                  />
                </PaneShell>
              ))}
            </div>
                  </ComposerSlotProvider>
            {/* Shared composer. Sits BELOW both panes so neither pane spends
                column height on it and their token bars stay on one line; the
                focused Chat portals into it (see ComposerSlot). */}
            {layout.split && <div ref={setComposerSlot} className="flex-shrink-0" />}
            </div>
          </div>
        )}
      </div>

      {/* Project Sessions Modal */}
      {initialCwd && (
        <ProjectSessionsModal
          isOpen={isProjectSessionsOpen}
          onClose={() => setIsProjectSessionsOpen(false)}
          cwd={initialCwd}
          onSelectSession={handleSelectSession}
          projectNumber={projectNumber}
          openSessionIds={tabs.map((tab) => tab.sessionId)}
        />
      )}

      {/* Git Worktree Modal */}
      {initialCwd && isGitRepo && (
        <GitWorktreeModal
          isOpen={isWorktreeOpen}
          onClose={() => setIsWorktreeOpen(false)}
          cwd={initialCwd}
        />
      )}

      {/* Alias Manager Modal */}
      {isAliasManagerOpen && (
        <AliasManager
          onClose={() => setIsAliasManagerOpen(false)}
          onSave={() => setIsAliasManagerOpen(false)}
        />
      )}

    </div>
    </SwipeableViewContainer>
    {/* Back to the phone UI: a floating bubble, outside the swipeable panels so
        their transform cannot carry it (narrow window or touch screen only). */}
    <UseMobileButton />
    </ChatProvider>
  );
}
