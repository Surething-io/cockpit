'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectSidebar, ProjectInfo } from './ProjectSidebar';
import { EmptyState } from './EmptyState';
import { SessionBrowser } from './SessionBrowser';
import { SettingsModal } from './SettingsModal';
import { HtmlAppsModal, type HtmlAppPreview } from '@cockpit/feature-explorer';
import { GLOBAL_STATE_FEED_URL, TokenStatsModal } from '@cockpit/feature-agent';
import { onWsReconnect, useWebSocket } from '@cockpit/shared-ui';
import { NoteModal } from './NoteModal';
import { SkillsModal } from '@cockpit/feature-skills';
import { BotsModal } from './BotsModal';
import { ActivityModal } from './ActivityModal';
import { AssistantDock } from './AssistantDock';
import { SessionCompleteToastContainer, showSessionCompleteToast } from '@cockpit/feature-agent';
import { publishTopic, useEffectQuery } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { browserUuid } from '@cockpit/shared-utils/browserUuid';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { fetchProjects, changeProjects } from './effect/projectClient';
import { touchRecentSession } from './effect/stateClient';
import { relayAllResources, relayResourceChange } from './resourceRelay';
import { buildProjectUrl, type InitialProjectTarget } from './projectUrl';
import { isProjectListMessage, type ProjectListChange, type ProjectListState } from '../projectList';
import { createProjectListSync } from './projectListSync';
import { recentSessionToTouch } from './recentNavigationPolicy';
import { resetSessionListScope, useGlobalSessionsRelay } from './globalSessionsRelay';
import { useWindowPresence } from './useWindowPresence';
import type { WindowPlace } from '../windowPresence';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

interface WorkspaceProps {
  initialCwd?: string;
  initialSessionId?: string;
  initialBlank?: boolean;
  /** Open the initial session on the Agent panel, whatever the project was left on. */
  initialAgent?: boolean;
}

export function Workspace({ initialCwd, initialSessionId, initialBlank, initialAgent }: WorkspaceProps) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [isSessionBrowserOpen, setIsSessionBrowserOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isTokenStatsOpen, setIsTokenStatsOpen] = useState(false);
  const [isNoteOpen, setIsNoteOpen] = useState(false);
  const [noteProjectCwd, setNoteProjectCwd] = useState<string | null>(null);
  const [isSkillsOpen, setIsSkillsOpen] = useState(false);
  const [isBotsOpen, setIsBotsOpen] = useState(false);
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [isHtmlAppsOpen, setIsHtmlAppsOpen] = useState(false);
  const [htmlAppPreviews, setHtmlAppPreviews] = useState<HtmlAppPreview[]>([]);
  const [activeHtmlAppPreviewPath, setActiveHtmlAppPreviewPath] = useState<string | null>(null);
  const [sessionNumbers, setSessionNumbers] = useState<Record<string, string>>({});
  // Live tab order per project, keyed by cwd. Fed by SESSION_NUMBERS messages —
  // both the replies to resolveSessionNumbers() and the unsolicited pushes each
  // TabManager sends whenever its tab array changes (open / close / drag).
  // A tab with no session yet (blank new tab) keeps its slot as null so the
  // positions after it stay honest.
  const [sessionOrders, setSessionOrders] = useState<Record<string, Array<string | null>>>({});
  // Projects whose frame holds an unsent composer draft, fed by PROJECT_DRAFT
  // pushes from each TabManager.
  const [draftCwds, setDraftCwds] = useState<ReadonlySet<string>>(() => new Set());
  const [isLoaded, setIsLoaded] = useState(false);
  // Lazy load: only render project iframes that have been activated before (ever-growing set)
  const [loadedCwds, setLoadedCwds] = useState<Set<string>>(new Set());
  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  // Initial session (and view intent) for a project, frozen at the moment the project
  // is first added. Read by getProjectUrl to build the iframe src, so the selected
  // sessionId reaches useTabState deterministically via the URL instead of a racy
  // post-onLoad postMessage. Never mutated after birth (mutating it would change the
  // iframe src and force a full reload), so later in-iframe session switches don't touch it.
  const initialSessionIdsRef = useRef<Map<string, InitialProjectTarget>>(new Map());
  // Track the current sessionId per project (used for URL updates, not iframe src)
  const projectSessionIdsRef = useRef<Map<string, string | null>>(new Map());
  // The panel each project shows, from its frame's VIEW_CHANGE.
  const projectViewsRef = useRef<Map<string, WindowPlace['view']>>(new Map());
  // Project index saved before screenshot; restored when screenshot completes
  const preScreenshotIndexRef = useRef<number | null>(null);

  // useEffectQuery interrupts the Fiber on unmount (equivalent to AbortController) and
  // funnels all errors into AppError.
  const projectsQuery = useEffectQuery(fetchProjects, []);

  // Mirror the Effect result into local state; render layer stays in plain React.
  useEffect(() => {
    if (projectsQuery.status === 'success') {
      const data = projectsQuery.data;
      setProjects([...(data.projects || [])]);
      setActiveIndex(data.activeIndex || 0);
      setCollapsed(data.collapsed || false);
      setIsLoaded(true);
    } else if (projectsQuery.status === 'error') {
      console.error('Failed to load projects:', projectsQuery.error);
      setIsLoaded(true);
    }
  }, [projectsQuery]);

  // This window's copy of the list. The ref carries it across changes that arrive
  // before React has rendered the previous one.
  const listRef = useRef<ProjectListState<ProjectInfo>>({ projects, activeIndex, collapsed });
  useEffect(() => { listRef.current = { projects, activeIndex, collapsed }; }, [projects, activeIndex, collapsed]);
  const adoptList = useCallback((next: ProjectListState<ProjectInfo>) => {
    if (next === listRef.current) return;
    listRef.current = next;
    setProjects([...next.projects]);
    setActiveIndex(next.activeIndex);
    setCollapsed(!!next.collapsed);
  }, []);
  // Every change this window makes is shown at once, then sent as the change it is
  // (projectList.ts) — never as this window's whole list, which may be out of date.
  const listSync = useMemo(() => createProjectListSync<ProjectInfo>({
    current: () => listRef.current,
    adopt: adoptList,
    read: fetchProjects,
    send: changeProjects,
    run: (effect) => { BrowserRuntime.runFork(effect); },
  }), [adoptList]);
  const changeList = useCallback((...changes: ProjectListChange[]) => listSync.change(changes), [listSync]);
  /** Show a project, adding it right below the one this window shows when it is not in the list. */
  const showProject = useCallback((cwd: string) => {
    const after = listRef.current.projects[listRef.current.activeIndex]?.cwd;
    changeList({ type: 'open', cwd, after }, { type: 'select', cwd });
  }, [changeList]);

  // Another window or a `cockpit project` command changed the list. This window's own
  // changes come back too, in the server's order, so every copy ends up the same.
  const onGlobalState = useCallback((message: unknown) => {
    if (relayResourceChange(message)) return;
    if (isProjectListMessage(message)) listSync.receive(message.changes);
  }, [listSync]);
  // Changes made before the socket was open, the first time included, were not announced
  // to this window: read the list again.
  useWebSocket({ url: GLOBAL_STATE_FEED_URL, onMessage: onGlobalState, onOpen: listSync.reload, enabled: isLoaded });
  useEffect(() => onWsReconnect(relayAllResources), []);

  // Where this window is, for `cockpit focus`; and `cockpit … show` goes through
  // the same OpenProject topic as every other jump.
  useWindowPresence(() => {
    const cwd = listRef.current.projects[listRef.current.activeIndex]?.cwd;
    if (!cwd) return null;
    return { cwd, sessionId: projectSessionIdsRef.current.get(cwd) || null, view: projectViewsRef.current.get(cwd) ?? null };
  }, ({ cwd, sessionId }) => publishTopic(Topics.OpenProject, { cwd, ...(sessionId ? { sessionId, switchToAgent: true } : {}) }));

  // Global navigation is a context switch, so preserve the session the user is
  // leaving as the return point. Local tab changes never pass through this policy.
  const touchBeforeGlobalNavigation = useCallback((targetCwd: string, targetSessionId?: string | null) => {
    const sourceCwd = projects[activeIndex]?.cwd;
    const source = sourceCwd
      ? { cwd: sourceCwd, sessionId: projectSessionIdsRef.current.get(sourceCwd) }
      : undefined;
    const session = recentSessionToTouch(source, { cwd: targetCwd, sessionId: targetSessionId });
    if (!session) return;
    BrowserRuntime.runFork(
      touchRecentSession(session.cwd, session.sessionId).pipe(
        Effect.catchAll(() => Effect.void)
      )
    );
  }, [projects, activeIndex]);

  // When activeIndex changes, add the corresponding project to the loaded set
  useEffect(() => {
    const cwd = projects[activeIndex]?.cwd;
    if (cwd) {
      setLoadedCwds(prev => prev.has(cwd) ? prev : new Set(prev).add(cwd));
    }
  }, [activeIndex, projects]);

  // Notify iframes of visibility changes (hidden iframes pause WebSocket and other resource-intensive operations)
  useEffect(() => {
    for (const [cwd, iframe] of iframeRefs.current.entries()) {
      const isActive = projects[activeIndex]?.cwd === cwd;
      iframe.contentWindow?.postMessage(
        { type: 'IFRAME_VISIBILITY', visible: isActive, projectNumber: projects.findIndex((project) => project.cwd === cwd) + 1 },
        '*'
      );
    }
  }, [activeIndex, projects]);

  // (Initial load moved to useEffectQuery + sync useEffect above)

  const handleOpenHtmlApp = useCallback((path: string) => {
    const cwd = projects[activeIndex]?.cwd;
    const iframe = cwd ? iframeRefs.current.get(cwd) : null;
    const targetWindow = iframe?.contentWindow;
    if (!targetWindow) return;
    const event = targetWindow.document.createEvent('CustomEvent');
    event.initCustomEvent('console-open-browser', false, false, { url: path });
    targetWindow.dispatchEvent(event);
  }, [activeIndex, projects]);

  const handleShowHtmlAppPreview = useCallback((item: HtmlAppPreview) => {
    setHtmlAppPreviews((prev) => (
      prev.some((preview) => preview.path === item.path) ? prev : [...prev, item]
    ));
    setActiveHtmlAppPreviewPath(item.path);
  }, []);

  const handleMinimizeHtmlAppPreview = useCallback(() => {
    setActiveHtmlAppPreviewPath(null);
  }, []);

  const handleCloseHtmlAppPreview = useCallback((path: string) => {
    setHtmlAppPreviews((prev) => prev.filter((item) => item.path !== path));
    setActiveHtmlAppPreviewPath((current) => (current === path ? null : current));
  }, []);

  // Ask mounted project frames for their live tab order when the recent-session
  // dropdown opens. Reading session.json here can lag behind a drag reorder;
  // the in-memory tab arrays are authoritative for the numbers currently shown.
  // Standing subscription to every frame's tab order. The sidebar's session
  // badges must renumber the instant a tab is dragged, and state.json cannot
  // serve that: /api/project-state merges the session list as a union with the
  // stored order first, so a pure reorder round-trips unchanged.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'SESSION_NUMBERS') return;
      const cwd = event.data.cwd;
      if (typeof cwd !== 'string' || !Array.isArray(event.data.sessionIds)) return;
      const ids = (event.data.sessionIds as unknown[]).map((id) => (typeof id === 'string' ? id : null));
      setSessionOrders((prev) => {
        const current = prev[cwd];
        if (current && current.length === ids.length && current.every((id, i) => id === ids[i])) return prev;
        return { ...prev, [cwd]: ids };
      });
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'PROJECT_DRAFT') return;
      const { cwd, hasDraft } = event.data;
      if (typeof cwd !== 'string') return;
      setDraftCwds((prev) => {
        if (prev.has(cwd) === !!hasDraft) return prev;
        const next = new Set(prev);
        if (hasDraft) next.add(cwd);
        else next.delete(cwd);
        return next;
      });
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  // "project.session" coordinate for every open tab, keyed `${cwd}\n${sessionId}`
  // — same shape resolveSessionNumbers() returns, but standing and live rather
  // than requested on dropdown open. Panels that are always mounted (pinned
  // sessions, scheduled tasks) read this one.
  // Sidebar order, for the notes board's project number chips.
  const noteProjectOrder = useMemo(() => projects.map((p) => p.cwd), [projects]);
  const liveSessionNumbers = useMemo(() => {
    const numbers: Record<string, string> = {};
    projects.forEach((project, projectIndex) => {
      (sessionOrders[project.cwd] ?? []).forEach((sessionId, tabIndex) => {
        if (sessionId) numbers[`${project.cwd}\n${sessionId}`] = `${projectIndex + 1}.${tabIndex + 1}`;
      });
    });
    return numbers;
  }, [projects, sessionOrders]);

  // One full-feed socket for every project's session column (global scope).
  useGlobalSessionsRelay(iframeRefs, liveSessionNumbers);

  const resolveSessionNumbers = useCallback((): Promise<Record<string, string>> => {
    const requestId = browserUuid();
    const projectNumbers = new Map(projects.map((project, index) => [project.cwd, index + 1]));
    const frames = [...iframeRefs.current.values()];
    if (frames.length === 0) return Promise.resolve({});

    return new Promise((resolve) => {
      const numbers: Record<string, string> = {};
      const pending = new Set(frames.map((frame) => frame.contentWindow).filter(Boolean));
      const finish = () => {
        window.removeEventListener('message', handleMessage);
        clearTimeout(timeoutId);
        setSessionNumbers(numbers);
        resolve(numbers);
      };
      const handleMessage = (event: MessageEvent) => {
        if (event.data?.type !== 'SESSION_NUMBERS' || event.data?.requestId !== requestId) return;
        if (!pending.delete(event.source as Window)) return;
        const projectNumber = projectNumbers.get(event.data.cwd);
        if (projectNumber && Array.isArray(event.data.sessionIds)) {
          event.data.sessionIds.forEach((sessionId: unknown, index: number) => {
            if (typeof sessionId === 'string') {
              numbers[`${event.data.cwd}\n${sessionId}`] = `${projectNumber}.${index + 1}`;
            }
          });
        }
        if (pending.size === 0) finish();
      };
      window.addEventListener('message', handleMessage);
      const timeoutId = window.setTimeout(finish, 300);
      frames.forEach((frame) => frame.contentWindow?.postMessage({ type: 'GET_SESSION_NUMBERS', requestId }, '*'));
    });
  }, [projects]);
  const projectNumbers = Object.fromEntries(projects.map((project, index) => [project.cwd, index + 1]));

  useEffect(() => {
    if (isSessionBrowserOpen) void resolveSessionNumbers();
  }, [isSessionBrowserOpen, resolveSessionNumbers]);

  // Utility function to update the browser address bar URL
  const updateUrl = useCallback((cwd: string, sessionId?: string, blank = false) => {
    const url = new URL(window.location.href);
    url.searchParams.set('cwd', cwd);
    if (sessionId) {
      url.searchParams.set('sessionId', sessionId);
    } else {
      url.searchParams.delete('sessionId');
    }
    if (blank) {
      url.searchParams.set('newChat', '1');
    } else {
      url.searchParams.delete('newChat');
    }
    // One-time intent of the link that opened this page; a reload must not repeat it.
    url.searchParams.delete('view');
    window.history.replaceState({}, '', url.toString());

    // Update the browser tab title. Project name only — an installed PWA window
    // already gets the app name from manifest `name`, so prefixing "Cockpit"
    // here would render as "OpenCockpit - Cockpit - <project>".
    const dirName = pathBaseName(cwd);
    document.title = dirName || 'Cockpit';
  }, []);

  // Handle cwd and sessionId from URL parameters
  const hasHandledInitialRef = useRef(false);
  useEffect(() => {
    if (!isLoaded || hasHandledInitialRef.current || !initialCwd) return;
    hasHandledInitialRef.current = true;

    // If initialSessionId is provided, freeze it for the iframe URL and track it
    if (initialSessionId) {
      initialSessionIdsRef.current.set(initialCwd, { sessionId: initialSessionId, ...(initialAgent ? { switchToAgent: true } : {}) });
      projectSessionIdsRef.current.set(initialCwd, initialSessionId);
    } else if (initialBlank) {
      initialSessionIdsRef.current.set(initialCwd, { blank: true });
      projectSessionIdsRef.current.set(initialCwd, null);
    }

    showProject(initialCwd);

    // Update URL
    updateUrl(initialCwd, initialSessionId, initialBlank);
  }, [isLoaded, initialCwd, initialSessionId, initialBlank, initialAgent, showProject, updateUrl]);

  // Listen for messages from iframes
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'GET_PROJECT_NUMBER') {
        const projectIndex = projects.findIndex((project) => project.cwd === event.data.cwd);
        if (projectIndex >= 0 && event.source && 'postMessage' in event.source) {
          // Cross-iframe reply; app topics do not address a specific child frame.
          (event.source as Window).postMessage({
            type: 'PROJECT_NUMBER',
            projectNumber: projectIndex + 1,
            visible: projectIndex === activeIndex,
          }, '*');
        }
        return;
      }
      // Session ID change notification (tab switch inside iframe)
      if (event.data?.type === 'SESSION_CHANGE' && event.data?.cwd && 'sessionId' in event.data) {
        const { cwd, sessionId } = event.data;
        // Record the current sessionId for this project
        if (typeof sessionId === 'string' && sessionId) {
          projectSessionIdsRef.current.set(cwd, sessionId);
        } else {
          projectSessionIdsRef.current.set(cwd, null);
        }
        // If this is the currently active project, update the URL
        const currentProject = projects[activeIndex];
        if (currentProject?.cwd === cwd) {
          updateUrl(cwd, typeof sessionId === 'string' ? sessionId : undefined, sessionId === null);
        }
      }
      if (event.data?.type === 'VIEW_CHANGE' && typeof event.data?.cwd === 'string') {
        projectViewsRef.current.set(event.data.cwd, event.data.view ?? null);
      }
      // Session complete notification (posted directly via postMessage when Chat completes, bypasses state.json watch)
      if (event.data?.type === 'SESSION_COMPLETE' && event.data?.cwd && event.data?.sessionId) {
        const { cwd, sessionId, lastUserMessage } = event.data;
        // Only show toast for projects other than the currently visible one (the user can already see the completion state for the active project)
        const currentProject = projects[activeIndex];
        if (currentProject?.cwd !== cwd) {
          const projectName = pathBaseName(cwd);
          void resolveSessionNumbers().then((numbers) => {
            const [mappedProjectNumber, sessionNumber] = numbers[`${cwd}\n${sessionId}`]?.split('.') ?? [];
            const projectIndex = projects.findIndex((project) => project.cwd === cwd);
            showSessionCompleteToast({
              projectName,
              message: lastUserMessage,
              cwd,
              sessionId,
              projectNumber: mappedProjectNumber ?? (projectIndex >= 0 ? projectIndex + 1 : undefined),
              sessionNumber,
            });
          });
        }
      }
      // Open token stats
      if (event.data?.type === 'OPEN_TOKEN_STATS') {
        setIsTokenStatsOpen(true);
      }
      // Open the activity ledger (top bar)
      if (event.data?.type === 'OPEN_ACTIVITY') {
        setIsActivityOpen(true);
      }
      // Open project notes
      if (event.data?.type === 'OPEN_NOTE' && event.data?.cwd) {
        const cwd = event.data.cwd;
        setNoteProjectCwd(cwd);
        setIsNoteOpen(true);
      }
      // Screenshot preparation: save current project index, switch to target project
      if (event.data?.type === 'SCREENSHOT_PREPARE' && event.data?.cwd) {
        preScreenshotIndexRef.current = activeIndex;
        // Reuse OPEN_PROJECT logic to switch projects
        const cwd = event.data.cwd;
        const existingIndex = projects.findIndex(p => p.cwd === cwd);
        if (existingIndex >= 0 && existingIndex !== activeIndex) {
          setActiveIndex(existingIndex);
        }
        return;
      }
      // Screenshot complete: restore the previous project
      if (event.data?.type === 'SCREENSHOT_DONE') {
        if (preScreenshotIndexRef.current !== null && preScreenshotIndexRef.current !== activeIndex) {
          setActiveIndex(preScreenshotIndexRef.current);
        }
        preScreenshotIndexRef.current = null;
        return;
      }
      // Request from inside an iframe to open or switch a project (worktree switch, session open, etc.)
      if (event.data?.type === 'OPEN_PROJECT' && event.data?.cwd) {
        const { cwd, sessionId, switchToAgent, file, keepRecency } = event.data;
        const targetSessionId = sessionId || '';
        if (!keepRecency) touchBeforeGlobalNavigation(cwd, targetSessionId || undefined);
        // Without a session the project keeps the one it is on.
        const shownSessionId = targetSessionId || projectSessionIdsRef.current.get(cwd) || '';
        projectSessionIdsRef.current.set(cwd, shownSessionId);

        const existingIndex = projects.findIndex(p => p.cwd === cwd);
        if (existingIndex >= 0) {
          // Project already exists, switch to its iframe
          if (targetSessionId) {
            const iframe = iframeRefs.current.get(cwd);
            if (iframe?.contentWindow) {
              iframe.contentWindow.postMessage({ type: 'SWITCH_SESSION', sessionId: targetSessionId, ...(switchToAgent ? { switchToAgent: true } : {}) }, '*');
            } else {
              // Project is in the list but its iframe was never mounted (lazy load):
              // postMessage would hit nothing and the first mount would default to the
              // most recent session. Freeze the sessionId for the URL so getProjectUrl
              // carries it on mount via the deterministic initialSessionId path.
              initialSessionIdsRef.current.set(cwd, { sessionId: targetSessionId, ...(switchToAgent ? { switchToAgent: true } : {}) });
            }
          }
          if (file) {
            const iframe = iframeRefs.current.get(cwd);
            if (iframe?.contentWindow) {
              iframe.contentWindow.postMessage({ type: 'OPEN_FILE', path: file }, '*');
            } else {
              // Never mounted: freeze the target into the iframe URL instead,
              // the same way a pending sessionId is carried.
              initialSessionIdsRef.current.set(cwd, { ...initialSessionIdsRef.current.get(cwd), file });
            }
          }
        } else if (targetSessionId || file) {
          // A new project: carried by its iframe URL, like a pending session above.
          initialSessionIdsRef.current.set(cwd, {
            ...(targetSessionId ? { sessionId: targetSessionId } : {}),
            ...(switchToAgent ? { switchToAgent: true } : {}),
            ...(file ? { file } : {}),
          });
        }
        showProject(cwd);
        updateUrl(cwd, shownSessionId);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [projects, activeIndex, updateUrl, showProject, resolveSessionNumbers, touchBeforeGlobalNavigation]);

  // Parent-window keyboard safety net.
  // iframes don't bubble keydown to the parent window, so the per-panel
  // listeners inside TabManager / FileBrowserModal don't run when focus is in
  // the left ProjectSidebar or one of the parent-window modals
  // (SessionBrowser / SettingsModal / NoteModal / SkillsModal / TokenStatsModal).
  // Without this, Cmd+P pops the browser print dialog, Cmd+S triggers "Save
  // Page As...", Cmd+F shows the native find bar, etc. We swallow them at the
  // parent root as a no-op; any parent-window component that wants to react
  // to these keys can still register its own listener and run alongside.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      // Cmd/Ctrl + P / F / S (no Shift) — block browser defaults.
      if (!e.shiftKey && (e.key === 'p' || e.key === 'f' || e.key === 's')) {
        e.preventDefault();
        return;
      }
      // Ctrl+- / Ctrl+Shift+- — keep parity with the in-iframe behavior
      // (intercepted everywhere; no action at the parent level).
      if (e.ctrlKey && !e.metaKey && e.code === 'Minus') {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Select project — only the sidebar's project row calls this (session badges,
  // lists and links go through handleSwitchProject / OPEN_PROJECT), so it is the
  // explicit "switch to this project" gesture: the session column returns to it.
  const handleSelectProject = useCallback((index: number) => {
    const selectedProject = projects[index];
    if (!selectedProject) return;
    resetSessionListScope();
    if (index !== activeIndex) {
      touchBeforeGlobalNavigation(
        selectedProject.cwd,
        projectSessionIdsRef.current.get(selectedProject.cwd),
      );
    }
    changeList({ type: 'select', cwd: selectedProject.cwd });
    if (selectedProject?.cwd) {
      // Update URL (using the tracked sessionId)
      const sessionId = projectSessionIdsRef.current.get(selectedProject.cwd);
      updateUrl(selectedProject.cwd, sessionId ?? undefined, sessionId === null);
    }
  }, [projects, activeIndex, changeList, updateUrl, touchBeforeGlobalNavigation]);

  // Favorite / unfavorite a project (its number turns amber)
  const handleToggleProjectStar = useCallback((index: number) => {
    const project = projects[index];
    if (project) changeList({ type: project.starred ? 'unstar' : 'star', cwd: project.cwd });
  }, [projects, changeList]);

  const handleRemoveProject = useCallback((index: number) => {
    const cwd = projects[index]?.cwd;
    if (cwd) changeList({ type: 'close', cwd });
  }, [projects, changeList]);

  const handleReorderProjects = useCallback((newProjects: ProjectInfo[]) => {
    changeList({ type: 'reorder', cwds: newProjects.map((p) => p.cwd) });
  }, [changeList]);

  const handleToggleCollapse = useCallback(() => {
    changeList({ type: 'collapse', collapsed: !collapsed });
  }, [collapsed, changeList]);

  // Add project (selected from SessionBrowser or EmptyState)
  const handleAddProject = useCallback((cwd: string, sessionId: string) => {
    touchBeforeGlobalNavigation(cwd, sessionId);
    // Track sessionId
    projectSessionIdsRef.current.set(cwd, sessionId);

    // Check if the project already exists
    const existingIndex = projects.findIndex(p => p.cwd === cwd);

    if (existingIndex >= 0) {
      // Already exists, notify iframe to switch session
      const iframe = iframeRefs.current.get(cwd);
      if (iframe?.contentWindow) {
        iframe.contentWindow.postMessage({
          type: 'SWITCH_SESSION',
          sessionId,
          switchToAgent: true,
        }, '*');
      } else {
        // Project is in the list but its iframe was never mounted (lazy load):
        // freeze the sessionId (+ agent view intent) for the iframe URL so the
        // first mount opens the requested session instead of the most recent one.
        initialSessionIdsRef.current.set(cwd, { sessionId, switchToAgent: true });
      }
    } else {
      // New project: freeze the selected sessionId (+ agent view intent) for the iframe URL
      initialSessionIdsRef.current.set(cwd, { sessionId, switchToAgent: true });
    }
    showProject(cwd);

    // Update URL
    updateUrl(cwd, sessionId);
    // Close SessionBrowser
    setIsSessionBrowserOpen(false);
  }, [projects, showProject, updateUrl, touchBeforeGlobalNavigation]);

  // Switch project/session (called from GlobalSessionMonitor)
  const handleSwitchProject = useCallback((cwd: string, sessionId: string) => {
    touchBeforeGlobalNavigation(cwd, sessionId);
    // Track sessionId
    projectSessionIdsRef.current.set(cwd, sessionId);

    const existingIndex = projects.findIndex(p => p.cwd === cwd);

    if (existingIndex >= 0) {
      // Project already exists, notify iframe to switch session
      const iframe = iframeRefs.current.get(cwd);
      if (iframe?.contentWindow) {
        iframe.contentWindow.postMessage({
          type: 'SWITCH_SESSION',
          sessionId,
          switchToAgent: true,
        }, '*');
      } else {
        // Project is in the list but its iframe was never mounted (lazy load):
        // freeze the sessionId (+ agent view intent) for the iframe URL so the
        // first mount opens the requested session instead of the most recent one.
        initialSessionIdsRef.current.set(cwd, { sessionId, switchToAgent: true });
      }
    } else {
      // New project: freeze the selected sessionId (+ agent view intent) for the iframe URL
      initialSessionIdsRef.current.set(cwd, { sessionId, switchToAgent: true });
    }
    showProject(cwd);

    // Update URL
    updateUrl(cwd, sessionId);
  }, [projects, showProject, updateUrl, touchBeforeGlobalNavigation]);

  // Reveal one terminal bubble (called from the running-terminals board): switch
  // to its project, swipe to Console, scroll the bubble into view. The session
  // the project was on is left as it is.
  const handleFocusTerminal = useCallback((cwd: string, commandId: string) => {
    const sessionId = projectSessionIdsRef.current.get(cwd) ?? undefined;
    touchBeforeGlobalNavigation(cwd, sessionId);
    const existingIndex = projects.findIndex(p => p.cwd === cwd);

    if (existingIndex >= 0) {
      const iframe = iframeRefs.current.get(cwd);
      if (iframe?.contentWindow) {
        iframe.contentWindow.postMessage({ type: 'FOCUS_CONSOLE_BUBBLE', commandId }, '*');
      } else {
        // Never mounted (lazy load): freeze the target into the iframe URL, the
        // same way a pending file is carried.
        initialSessionIdsRef.current.set(cwd, { ...initialSessionIdsRef.current.get(cwd), bubble: commandId });
      }
    } else {
      initialSessionIdsRef.current.set(cwd, { bubble: commandId });
    }
    showProject(cwd);

    updateUrl(cwd, sessionId);
  }, [projects, showProject, updateUrl, touchBeforeGlobalNavigation]);

  // Build iframe URL. For a project opened with a specific session, carry the sessionId
  // (and, when the open intent was "jump into a session", view=agent) in the URL so that
  // useTabState inside the iframe activates it deterministically on mount. The value is
  // read from initialSessionIdsRef, which is frozen at project birth, so the src string is
  // stable across re-renders (in-iframe session switches never change it → no iframe reload).
  const getProjectUrl = (project: ProjectInfo) => {
    const initial = initialSessionIdsRef.current.get(project.cwd);
    return buildProjectUrl(project.cwd, initial);
  };

  // Wait for initial load to complete
  if (!isLoaded) {
    return (
      <div className="h-dvh flex items-center justify-center bg-card">
        <div className="flex items-center gap-2 text-muted-foreground">
          <svg className="animate-spin h-5 w-5" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span>{t('workspace.loadingText')}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="h-dvh flex bg-background overflow-hidden">
      {/* Left project list */}
      <ProjectSidebar
        projects={projects}
        activeIndex={activeIndex}
        collapsed={collapsed}
        currentCwd={projects[activeIndex]?.cwd}
        onSelectProject={handleSelectProject}
        onRemoveProject={handleRemoveProject}
        onToggleProjectStar={handleToggleProjectStar}
        onReorderProjects={handleReorderProjects}
        onToggleCollapse={handleToggleCollapse}
        onOpenSessionBrowser={() => setIsSessionBrowserOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenNote={(cwd) => { setNoteProjectCwd(cwd ?? null); setIsNoteOpen(true); }}
        onOpenSkills={() => setIsSkillsOpen(true)}
        onOpenBots={() => setIsBotsOpen(true)}
        onOpenApps={() => setIsHtmlAppsOpen(true)}
        htmlAppPreviews={htmlAppPreviews}
        activeHtmlAppPreviewPath={activeHtmlAppPreviewPath}
        onShowHtmlAppPreview={handleShowHtmlAppPreview}
        onSwitchProject={handleSwitchProject}
        onFocusTerminal={handleFocusTerminal}
        onResolveSessionNumbers={resolveSessionNumbers}
        sessionOrders={sessionOrders}
        draftCwds={draftCwds}
        sessionNumbers={liveSessionNumbers}
      />

      {/* Right content area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {projects.length === 0 ? (
          // Empty state: show all session list
          <EmptyState onBrowseProjects={() => setIsSessionBrowserOpen(true)} />
        ) : (
          // Project iframe container (lazy load: only render projects that have been activated)
          <div className="flex-1 relative overflow-hidden">
            {projects.map((project, index) => (
              loadedCwds.has(project.cwd) && (
                <iframe
                  key={project.cwd}
                  ref={(el) => {
                    if (el) {
                      iframeRefs.current.set(project.cwd, el);
                    } else {
                      iframeRefs.current.delete(project.cwd);
                    }
                  }}
                  src={getProjectUrl(project)}
                  className={`absolute inset-0 w-full h-full border-0 ${
                    index === activeIndex ? 'block' : 'hidden'
                  }`}
                  title={`Project: ${project.cwd}`}
                />
              )
            ))}
          </div>
        )}
      </div>

      {/* SessionBrowser Modal */}
      <SessionBrowser
        isOpen={isSessionBrowserOpen}
        onClose={() => setIsSessionBrowserOpen(false)}
        onSelectSession={handleAddProject}
        sessionNumbers={sessionNumbers}
        projectNumbers={projectNumbers}
        onAddProject={(cwd) => {
          const existingIndex = projects.findIndex(p => p.cwd === cwd);
          touchBeforeGlobalNavigation(
            cwd,
            existingIndex >= 0 ? projectSessionIdsRef.current.get(cwd) : undefined,
          );
          showProject(cwd);
          setIsSessionBrowserOpen(false);
        }}
      />

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />

      {/* Token Stats Modal */}
      <TokenStatsModal
        isOpen={isTokenStatsOpen}
        onClose={() => setIsTokenStatsOpen(false)}
      />

      {/* Note Modal */}
      <NoteModal
        isOpen={isNoteOpen}
        onClose={() => { setIsNoteOpen(false); setNoteProjectCwd(null); }}
        projectCwd={noteProjectCwd}
        currentCwd={projects[activeIndex]?.cwd}
        projectOrder={noteProjectOrder}
      />

      {/* Skills Modal */}
      <SkillsModal
        isOpen={isSkillsOpen}
        onClose={() => setIsSkillsOpen(false)}
      />

      <BotsModal
        isOpen={isBotsOpen}
        onClose={() => setIsBotsOpen(false)}
        onOpenSession={handleSwitchProject}
      />

      <ActivityModal
        isOpen={isActivityOpen}
        onClose={() => setIsActivityOpen(false)}
      />

      {/* HTML Apps Modal */}
      <HtmlAppsModal
        isOpen={isHtmlAppsOpen}
        htmlAppPreviews={htmlAppPreviews}
        activeHtmlAppPreviewPath={activeHtmlAppPreviewPath}
        onShowHtmlAppPreview={handleShowHtmlAppPreview}
        onMinimizeHtmlAppPreview={handleMinimizeHtmlAppPreview}
        onCloseHtmlAppPreview={handleCloseHtmlAppPreview}
        onClose={() => setIsHtmlAppsOpen(false)}
        onOpenApp={handleOpenHtmlApp}
      />

      {/* Bottom-left session complete notification */}
      <SessionCompleteToastContainer onNavigate={handleSwitchProject} />

      {/* The assistant session's bubble and popup, over every project */}
      <AssistantDock onOpenSession={handleSwitchProject} />

      {/* Narrow window: way back to the mobile route */}
    </div>
  );
}
