'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, Bot, Joystick } from 'lucide-react';
import { ProjectItem, type ProjectSessionBadge } from './ProjectItem';
import { GlobalSessionMonitor, GlobalSession } from '@cockpit/feature-agent';
import { PinnedSessionsPanel } from '@cockpit/feature-agent';
import { ScheduledTasksPanel } from '@cockpit/feature-agent';
import { RunningTerminalsPanel } from '@cockpit/feature-console';
import { usePinnedSessions } from '@cockpit/feature-agent';
import { useScheduledTasks } from '@cockpit/feature-agent';
import { useWebSocket, toast } from '@cockpit/shared-ui';
import { useLatestVersion } from './useLatestVersion';
import { useSelfUpdate } from './useSelfUpdate';
import { AppWindow, MoreHorizontal } from 'lucide-react';
import type { HtmlAppPreview } from '@cockpit/feature-explorer';
import { handleProjectSidebarMessage } from './projectSidebarMessages';
import { showGlobalSessionList, showScheduledTaskList } from './globalSessionsRelay';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';

export interface ProjectInfo {
  cwd: string;
  sessionId?: string;
  /** Favorited: the number is painted like a favorited session's. */
  starred?: boolean;
}

/** A w-56 row fits three 16px badges next to a truncated project name; beyond
 *  that they crowd out the name, and the overflow is one click away in the
 *  project's own session list anyway. Extras are dropped, not counted. */
const MAX_SESSION_BADGES = 3;

const sessionBadgeStatusRank = (status: string): number =>
  status === 'unread' ? 0 : status === 'loading' ? 1 : 2;

interface ProjectSidebarProps {
  projects: ProjectInfo[];
  activeIndex: number;
  collapsed: boolean;
  currentCwd?: string;
  onSelectProject: (index: number) => void;
  onRemoveProject: (index: number) => void;
  /** Click on a project number: favorite / unfavorite it. */
  onToggleProjectStar: (index: number) => void;
  onReorderProjects: (projects: ProjectInfo[]) => void;
  onToggleCollapse: () => void;
  onOpenSessionBrowser: () => void;
  onOpenSettings: () => void;
  onOpenNote: (cwd?: string) => void;
  onOpenSkills: () => void;
  onOpenBots: () => void;
  /** Opens the activity board: what `cockpit` commands changed. */
  onOpenActivity: () => void;
  onOpenApps: () => void;
  htmlAppPreviews: HtmlAppPreview[];
  activeHtmlAppPreviewPath: string | null;
  onShowHtmlAppPreview: (item: HtmlAppPreview) => void;
  onSwitchProject: (cwd: string, sessionId: string) => void;
  /** Open the project on its Console panel and reveal one terminal bubble. */
  onFocusTerminal: (cwd: string, commandId: string) => void;
  onResolveSessionNumbers: () => Promise<Record<string, string>>;
  /** Live tab order per project cwd, pushed up by each project iframe (null =
   *  a tab with no session yet). Absent for projects whose iframe has never
   *  been mounted (lazy load). */
  sessionOrders: Record<string, Array<string | null>>;
  /** Project cwds whose frame reports an unsent composer draft. */
  draftCwds: ReadonlySet<string>;
  /** Live "project.session" coordinates, keyed `${cwd}\n${sessionId}`. */
  sessionNumbers: Record<string, string>;
}

// Extract project name from cwd
function getProjectName(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

function AppsDockIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="6" height="6" rx="1.5" />
      <rect x="4" y="14" width="6" height="6" rx="1.5" />
      <rect x="14" y="14" width="6" height="6" rx="1.5" />
      <path d="M17 3v8" />
      <path d="M13 7h8" />
    </svg>
  );
}

/**
 * The sidebar "Apps" row: the label opens the apps board, and the open
 * (minimised) HTML apps sit inline to its right — up to three icons, the fourth
 * slot becomes "more" listing the rest. A click on an icon brings the app back.
 * Collapsed sidebar: just the mark, with a count badge; a click opens the board
 * when nothing is open, else a list of the open apps plus "all apps".
 */
const APP_ICON_SLOTS = 3;

function AppsEntry({ collapsed, previews, activePath, onOpenApps, onShowPreview }: {
  collapsed: boolean;
  previews: HtmlAppPreview[];
  activePath: string | null;
  onOpenApps: () => void;
  onShowPreview: (item: HtmlAppPreview) => void;
}) {
  const { t } = useTranslation();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!popoverRef.current?.contains(e.target as Node)) setPopoverOpen(false);
    };
    document.addEventListener('mousedown', onDocClick, true);
    return () => document.removeEventListener('mousedown', onDocClick, true);
  }, [popoverOpen]);

  // Three icons at most; from the fourth open app on, the fourth slot is "more".
  const overflow = previews.length > APP_ICON_SLOTS;
  const inline = previews.slice(0, APP_ICON_SLOTS);
  const rest = previews.slice(APP_ICON_SLOTS);

  const show = (item: HtmlAppPreview) => {
    onShowPreview(item);
    setPopoverOpen(false);
  };

  const listRow = (item: HtmlAppPreview) => (
    <button
      key={item.path}
      type="button"
      onClick={() => show(item)}
      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left hover:bg-hover transition-colors ${
        activePath === item.path ? 'text-brand' : 'text-muted-foreground hover:text-foreground'
      }`}
      title={item.path}
    >
      <span className="h-6 w-6 flex-shrink-0 rounded-md border border-border/70 flex items-center justify-center">
        {item.icon ? <span className="text-sm leading-none">{item.icon}</span> : <AppWindow className="w-3.5 h-3.5" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium truncate">{item.title}</span>
        <span className="block text-[10px] font-mono text-muted-foreground truncate">{item.path}</span>
      </span>
    </button>
  );

  const popover = (items: HtmlAppPreview[], withAllApps: boolean) => (
    <div className="absolute left-full bottom-0 ml-2 w-64 rounded-lg border border-border bg-card shadow-lv3 z-50">
      <div className="max-h-[19.75rem] overflow-y-auto p-1.5 space-y-1">
        {withAllApps && (
          <button
            type="button"
            onClick={() => { onOpenApps(); setPopoverOpen(false); }}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-muted-foreground hover:text-foreground hover:bg-hover transition-colors"
          >
            <span className="h-6 w-6 flex-shrink-0 rounded-md border border-border/70 flex items-center justify-center">
              <AppsDockIcon className="w-3.5 h-3.5" />
            </span>
            <span className="text-xs font-medium truncate">{t('workspace.apps')}</span>
          </button>
        )}
        {items.map(listRow)}
      </div>
    </div>
  );

  if (collapsed) {
    return (
      <div ref={popoverRef} className="relative">
        <button
          type="button"
          onClick={() => (previews.length ? setPopoverOpen((o) => !o) : onOpenApps())}
          className={`relative w-full flex items-center justify-center px-2 py-2 rounded-lg hover:bg-hover transition-colors ${
            activePath ? 'text-brand' : 'text-muted-foreground hover:text-foreground'
          }`}
          title={t('workspace.apps')}
        >
          <AppsDockIcon className="w-5 h-5 flex-shrink-0" />
          {previews.length > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 text-muted-foreground text-xs font-medium rounded-full flex items-center justify-center bg-popover border border-border">
              {previews.length}
            </span>
          )}
        </button>
        {popoverOpen && popover(previews, true)}
      </div>
    );
  }

  return (
    <div ref={popoverRef} className="relative flex items-center gap-1 rounded-lg hover:bg-hover transition-colors">
      <button
        type="button"
        onClick={onOpenApps}
        className="flex-1 min-w-0 flex items-center gap-2 px-2 py-2 text-muted-foreground hover:text-foreground"
      >
        <AppsDockIcon className="w-5 h-5 flex-shrink-0" />
        <span className="text-sm">{t('workspace.apps')}</span>
      </button>
      {previews.length > 0 && (
        <div className="flex items-center gap-1 pr-1.5 flex-shrink-0">
          {inline.map((item) => (
            <button
              key={item.path}
              type="button"
              onClick={() => show(item)}
              className={`h-6 w-6 rounded-md border flex items-center justify-center transition-colors ${
                activePath === item.path ? 'border-brand/80 text-brand' : 'border-border/70 text-muted-foreground hover:border-brand/70 hover:text-brand'
              }`}
              data-tooltip={item.title}
              aria-label={item.title}
            >
              {item.icon ? <span className="text-sm leading-none">{item.icon}</span> : <AppWindow className="w-3.5 h-3.5" />}
            </button>
          ))}
          {overflow && (
            <button
              type="button"
              onClick={() => setPopoverOpen((o) => !o)}
              className="h-6 w-6 rounded-md border border-border/70 text-muted-foreground hover:border-brand/70 hover:text-brand flex items-center justify-center transition-colors"
              data-tooltip={t('common.loadMore')}
              aria-label={t('common.loadMore')}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
      {popoverOpen && popover(rest, false)}
    </div>
  );
}

export function ProjectSidebar({
  projects,
  activeIndex,
  collapsed,
  currentCwd,
  onSelectProject,
  onRemoveProject,
  onToggleProjectStar,
  onReorderProjects,
  onToggleCollapse,
  onOpenSessionBrowser,
  onOpenSettings,
  onOpenNote,
  onOpenSkills,
  onOpenBots,
  onOpenActivity,
  onOpenApps,
  htmlAppPreviews,
  activeHtmlAppPreviewPath,
  onShowHtmlAppPreview,
  onSwitchProject,
  onFocusTerminal,
  onResolveSessionNumbers,
  sessionOrders,
  draftCwds,
  sessionNumbers,
}: ProjectSidebarProps) {
  const { t, i18n } = useTranslation();
  const projectOrder = useMemo(() => projects.map((p) => p.cwd), [projects]);
  const { latest: latestVersion, hasUpdate } = useLatestVersion();
  const [updatePopoverOpen, setUpdatePopoverOpen] = useState(false);
  const updatePopoverRef = useRef<HTMLDivElement | null>(null);
  // Close popover when clicking anywhere outside it. The entire right
  // content area is a per-project <iframe> (see Workspace.tsx), so clicks
  // there never reach this document — but they do steal the parent
  // window's focus, hence the blur listener (same pattern as
  // the old recent-sessions dropdown). Capture phase on mousedown so in-document
  // components that stopPropagation (e.g. xterm) can't swallow it.
  useEffect(() => {
    if (!updatePopoverOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!updatePopoverRef.current?.contains(e.target as Node)) {
        setUpdatePopoverOpen(false);
      }
    };
    const onBlur = () => setUpdatePopoverOpen(false);
    document.addEventListener('mousedown', onDocClick, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDocClick, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [updatePopoverOpen]);
  const copyUpgradeCmd = useCallback(() => {
    navigator.clipboard.writeText('cockpit update');
    toast(t('workspace.upgradeCommandCopied'));
    setUpdatePopoverOpen(false);
  }, [t]);
  const { isUpdating, start: beginUpdate } = useSelfUpdate();
  // Close the popover and hand the whole flow to UpdateProgressCard. Progress
  // does not belong in a popover anchored to a button: it is 224px wide, it
  // unmounts the moment the user clicks anywhere else, and the update runs for
  // minutes with the server absent for most of them. Outcome reporting moved
  // there too — a 3s toast is the wrong lifetime for a failure the user has to
  // act on.
  const startUpdate = useCallback(() => {
    setUpdatePopoverOpen(false);
    beginUpdate();
  }, [beginUpdate]);
  const { pinnedSessions, unpinSession, reorder } = usePinnedSessions();
  const { tasks: scheduledTasks, unreadCount: scheduledUnread, reload: reloadScheduled, pauseTask, resumeTask, triggerTask, deleteTask: deleteScheduledTask, updateTask: updateScheduledTask, createTask: createScheduledTask } = useScheduledTasks();
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [sessions, setSessions] = useState<GlobalSession[]>([]);
  const sessionsRef = useRef(sessions);
  useEffect(() => { sessionsRef.current = sessions; });

  const reloadScheduledRef = useRef(reloadScheduled);
  useEffect(() => { reloadScheduledRef.current = reloadScheduled; });

  const handleGlobalStateMessage = useCallback((msg: unknown) => {
    try {
      handleProjectSidebarMessage(msg, setSessions, reloadScheduledRef.current);
    } catch {
      // Ignore parse errors
    }
  }, []);

  useWebSocket({
    url: '/ws/global-state',
    onMessage: handleGlobalStateMessage,
  });

  // A running / unread badge on "recent sessions": switch the session column to
  // the global list and open the newest session in that state. Goes through
  // OpenProject with keepRecency, like a row of that list, so the session being
  // left is not touched and the list does not re-sort under the user.
  const handleRecentBadgeClick = useCallback((status: 'loading' | 'unread') => {
    const target = sessionsRef.current
      .filter((s) => s.status === status)
      .sort((a, b) => b.lastActive - a.lastActive)[0];
    showGlobalSessionList();
    if (target) publishTopic(Topics.OpenProject, { cwd: target.cwd, sessionId: target.sessionId, switchToAgent: true, keepRecency: true });
  }, []);

  // Derive dot state directly from session.status (single source of truth: state.json)
  const loadingCwds = new Set(
    sessions.filter(s => s.status === 'loading').map(s => s.cwd)
  );
  const unreadCwds = new Set(
    sessions.filter(s => s.status === 'unread').map(s => s.cwd)
  );

  // Per-project session badges: recent sessions with a known live tab position
  // are shown even when idle, so the tab numbers visible in the recent-session
  // list are also available directly on the project row. Running/unread sessions
  // stay visible with a '·' placeholder while their project's tab order is not
  // known yet. A tab drag renumbers the badges immediately.
  const badgesByCwd = useMemo(() => {
    const map = new Map<string, ProjectSessionBadge[]>();
    for (const project of projects) {
      const order = sessionOrders[project.cwd] ?? [];
      const prioritized = sessions
        .filter((s) => s.cwd === project.cwd)
        .map((s) => ({ session: s, position: order.indexOf(s.sessionId) }))
        .filter(({ session, position }) => (
          position >= 0 || session.status === 'loading' || session.status === 'unread'
        ))
        .sort((a, b) => {
          const statusDifference = sessionBadgeStatusRank(a.session.status)
            - sessionBadgeStatusRank(b.session.status);
          if (statusDifference !== 0) return statusDifference;
          return b.session.lastActive - a.session.lastActive;
        });
      const mostRecentNormal = prioritized.find(
        ({ session }) => sessionBadgeStatusRank(session.status) === 2,
      );
      const items = prioritized
        .filter(({ session }) => {
          return sessionBadgeStatusRank(session.status) < 2
            || session === mostRecentNormal?.session;
        })
        .slice(0, MAX_SESSION_BADGES)
        .sort((a, b) => {
          if (a.position < 0) return b.position < 0 ? 0 : 1;
          if (b.position < 0) return -1;
          return a.position - b.position;
        })
        .map(({ session, position }): ProjectSessionBadge => ({
          sessionId: session.sessionId,
          label: position >= 0 ? String(position + 1) : '·',
          status: session.status === 'loading'
            ? 'loading'
            : session.status === 'unread'
              ? 'unread'
              : 'normal',
          ...(session.bot ? { bot: session.bot } : {}),
        }));
      if (items.length > 0) map.set(project.cwd, items);
    }
    return map;
  }, [projects, sessions, sessionOrders]);

  // Drag start
  const handleDragStart = useCallback((index: number) => {
    setDragIndex(index);
  }, []);

  // Drag over
  const handleDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== index) {
      setDragOverIndex(index);
    }
  }, [dragIndex]);

  // Drop
  const handleDrop = useCallback((targetIndex: number) => {
    if (dragIndex !== null && dragIndex !== targetIndex) {
      const newProjects = [...projects];
      const [removed] = newProjects.splice(dragIndex, 1);
      newProjects.splice(targetIndex, 0, removed);
      onReorderProjects(newProjects);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  }, [dragIndex, projects, onReorderProjects]);

  // Drag end
  const handleDragEnd = useCallback(() => {
    setDragIndex(null);
    setDragOverIndex(null);
  }, []);

  return (
    <div
      className={`h-full bg-card border-r border-border flex flex-col transition-all duration-200 ${
        collapsed ? 'w-12' : 'w-56'
      }`}
    >
      {/* Open project button + collapse button */}
      <div className="group p-2 border-b border-border relative">
        <button
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${
            collapsed ? 'justify-center' : ''
          }`}
          onClick={onOpenSessionBrowser}
          // Collapsed-only: expanded state already renders the same label below.
          title={collapsed ? t('workspace.openProject') : undefined}
        >
          {/* Same folder mark as the other two entry points to this action
              (EmptyState's button and SessionBrowser's "open folder"), so the
              icon reads as "open a project" wherever it appears. */}
          <svg className="w-5 h-5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 10v6m3-3H9m-4 7h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
          </svg>
          {!collapsed && <span className="text-sm">{t('workspace.openProject')}</span>}
        </button>
        {/* Collapse button — hidden until hover on pointer devices, always shown on touch (hover: none) */}
        {collapsed ? (
          // Collapsed state: overlay the entire button area
          <button
            className="absolute inset-0 m-2 flex items-center justify-center px-2 py-2 rounded-lg bg-popover shadow-lv1 text-foreground transition z-10 opacity-0 group-hover:opacity-100 touch:opacity-100"
            onClick={onToggleCollapse}
            title={t('workspace.expandSidebar')}
          >
            <svg
              className="w-5 h-5 flex-shrink-0 rotate-180"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        ) : (
          <button
            className="absolute top-1/2 -translate-y-1/2 right-2 p-2 rounded-lg bg-popover shadow-lv1 text-foreground transition z-10 opacity-0 group-hover:opacity-100 touch:opacity-100"
            onClick={onToggleCollapse}
            title={t('workspace.collapseSidebar')}
          >
            <svg
              className="w-5 h-5 flex-shrink-0"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
        )}
      </div>

      {/* Project list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {projects.map((project, index) => (
          <div
            key={project.cwd}
            draggable
            onDragStart={() => handleDragStart(index)}
            onDragOver={(e) => handleDragOver(e, index)}
            onDrop={() => handleDrop(index)}
            onDragEnd={handleDragEnd}
            className={`${
              dragOverIndex === index ? 'border-t-2 border-brand' : ''
            } ${dragIndex === index ? 'opacity-50' : ''}`}
          >
            <ProjectItem
              index={index}
              name={getProjectName(project.cwd)}
              cwd={project.cwd}
              isActive={index === activeIndex}
              collapsed={collapsed}
              hasUnread={unreadCwds.has(project.cwd)}
              isLoading={loadingCwds.has(project.cwd)}
              hasDraft={draftCwds.has(project.cwd)}
              sessionBadges={badgesByCwd.get(project.cwd)}
              onClick={() => onSelectProject(index)}
              onSelectSession={(sessionId) => onSwitchProject(project.cwd, sessionId)}
              starred={!!project.starred}
              onToggleStar={() => onToggleProjectStar(index)}
              onRemove={() => onRemoveProject(index)}
              onOpenNote={() => onOpenNote(project.cwd)}
            />
          </div>
        ))}
      </div>

      {/* Bottom button area */}
      <div className="p-2 border-t border-border space-y-1">
        {/* Recent sessions */}
        <GlobalSessionMonitor
          projectOrder={projectOrder}
          currentCwd={currentCwd}
          onSwitchProject={onSwitchProject}
          onResolveSessionNumbers={onResolveSessionNumbers}
          collapsed={collapsed}
          sessions={sessions}
          onBadgeClick={handleRecentBadgeClick}
        />
        {/* Pinned sessions */}
        <PinnedSessionsPanel
          collapsed={collapsed}
          projectOrder={projectOrder}
          currentCwd={currentCwd}
          pinnedSessions={pinnedSessions}
          sessionNumbers={sessionNumbers}
          onSwitchProject={onSwitchProject}
          onUnpin={unpinSession}
          onReorder={reorder}
        />
        {/* Scheduled tasks */}
        <ScheduledTasksPanel
          collapsed={collapsed}
          projectOrder={projectOrder}
          currentCwd={currentCwd}
          tasks={scheduledTasks}
          unreadCount={scheduledUnread}
          sessionNumbers={sessionNumbers}
          onSwitchProject={onSwitchProject}
          onPause={pauseTask}
          onResume={resumeTask}
          onTrigger={triggerTask}
          onDelete={deleteScheduledTask}
          onUpdateTask={updateScheduledTask}
          onCreateTask={createScheduledTask}
          onBadgeClick={showScheduledTaskList}
        />
        {/* Running terminals (all projects) */}
        <RunningTerminalsPanel
          collapsed={collapsed}
          currentCwd={currentCwd}
          projectOrder={projectOrder}
          onFocusTerminal={onFocusTerminal}
        />
        {/* Notes */}
        <button
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${
            collapsed ? 'justify-center' : ''
          }`}
          onClick={() => onOpenNote()}
          title={collapsed ? t('workspace.notes') : undefined}
        >
          <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
          </svg>
          {!collapsed && <span className="text-sm">{t('workspace.notes')}</span>}
        </button>
        {/* Apps: opens the HTML apps board; the open apps sit inline. */}
        <AppsEntry
          collapsed={collapsed}
          previews={htmlAppPreviews}
          activePath={activeHtmlAppPreviewPath}
          onOpenApps={onOpenApps}
          onShowPreview={onShowHtmlAppPreview}
        />
        {/* Skills */}
        <button
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${
            collapsed ? 'justify-center' : ''
          }`}
          onClick={onOpenSkills}
          title={collapsed ? t('workspace.skills') : undefined}
        >
          {/* Joystick: the product is "the cockpit that drives AI", and a skill
              (/qa, /cr, ...) is how the user actually steers it — the control
              stick is the cockpit metaphor's own instrument, not a stray gaming
              reference. Its ball head + shaft + base spans y 3–21, matching
              star / history / alarm-clock in this rail.

              Four marks were ruled out, all for reasons that outlive this line:
              - star, because it means "favourite" — PinnedSessionsPanel uses it
                three rows up in this same rail, and TabBar stamps it on a
                favourited tab;
              - wrench, because it already means "tool call" in DiffViewerModal,
                and a Claude Code tool is not a skill;
              - graduation cap, on optics rather than meaning: in lucide's 24x24
                box it spans y 5.2–19 (~13.8 tall) while star, history and
                alarm-clock all span ~3–21 (~18), so it reads visibly short in a
                vertical rail. It cannot be scaled up to compensate either — it
                is nearly full-width already (x 2.6–22), so matching the height
                would burst the w-5 box and collide with the label;
              - gamepad / gamepad-2, same optical problem (y 6–18 and 5–19), so a
                controller was never an option;
              - sliders-vertical, which is the closest lucide has to a throttle
                lever and was tried here, but it is the near-universal settings /
                filter mark and the Settings row sits at the bottom of this same
                rail — the wrench's clash again, one row further down. lucide has
                no throttle/thrust/lever glyph at all, so there is no version of
                that idea without this collision. */}
          <Joystick className="w-5 h-5 flex-shrink-0" />
          {!collapsed && <span className="text-sm">{t('workspace.skills')}</span>}
        </button>
        {/* Bots */}
        <button
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${collapsed ? 'justify-center' : ''}`}
          onClick={onOpenBots}
          title={collapsed ? t('workspace.bots') : undefined}
        >
          <Bot className="w-5 h-5 flex-shrink-0" />
          {!collapsed && <span className="text-sm">{t('workspace.bots')}</span>}
        </button>
        {/* Activity: changes `cockpit` commands made, from any caller */}
        <button
          className={`w-full flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${collapsed ? 'justify-center' : ''}`}
          onClick={onOpenActivity}
          title={collapsed ? t('workspace.activity') : undefined}
        >
          <Activity className="w-5 h-5 flex-shrink-0" />
          {!collapsed && <span className="text-sm">{t('workspace.activity')}</span>}
        </button>
        {/* Settings row — the whole row is one click target (opens the
            Settings modal). Help is a secondary action nested inside the
            same row, positioned absolutely on the right like ProjectItem's
            note/close buttons. Clicking the Help icon stops propagation so
            it doesn't also fire Settings.

            Layout choices match the project-list item pattern:
              - Whole row uses a single hover background (one item, not two)
              - Help icon is small (w-3.5 h-3.5) like other secondary actions
              - Help link is hidden when the sidebar is collapsed — folding is
                a space-saving mode, and the help entry-point is for new users
                who would be in the expanded view anyway.

            The href computes zh/en from the live i18n language. Switching
            language in-app re-renders this component and updates the link. */}
        <div
          className={`relative flex items-center gap-2 px-2 py-2 rounded-lg cursor-pointer text-muted-foreground hover:text-foreground hover:bg-hover transition-colors ${
            collapsed ? 'justify-center' : ''
          }`}
          onClick={onOpenSettings}
          title={t('workspace.settings')}
        >
          <div className="relative flex-shrink-0">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            {/* Collapsed-state update marker: small red dot on the gear's
                top-right when there's an update — the only signal we can
                fit in a collapsed footer. */}
            {collapsed && hasUpdate && (
              <span
                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-red-500"
                title={latestVersion ? t('workspace.updateAvailable', { version: latestVersion }) : undefined}
              />
            )}
          </div>
          {!collapsed && <span className="flex-1 text-sm">{t('workspace.settings')}</span>}
          {/* Update version pill — only renders when there's a newer
              @surething/cockpit on npm. Brand-coloured, clickable, opens a
              small popover with the two actions (copy command, view
              changelog). stopPropagation everywhere so clicks here don't
              also fire the row-level Settings open. */}
          {!collapsed && hasUpdate && latestVersion && (
            /* -mr-2 fully cancels the row's `gap-2` so the version pill
               sits flush next to the Help icon — they read as one tight
               right-edge cluster. */
            <div ref={updatePopoverRef} className="relative -mr-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setUpdatePopoverOpen((v) => !v);
                }}
                className="px-1.5 py-0.5 rounded text-xs font-mono font-medium text-brand hover:bg-brand/10 transition-colors"
                title={t('workspace.updateAvailable', { version: latestVersion })}
                aria-label={t('workspace.updateAvailable', { version: latestVersion })}
              >
                v{latestVersion}
              </button>
              {updatePopoverOpen && (
                <div
                  /* Anchor to the version pill's top-right corner so the
                     popover floats into the main panel area (right + up),
                     not into the sidebar (which would clip on the left
                     edge given the sidebar is narrow). `left-full` puts
                     the popover's left edge at the pill's right edge;
                     `bottom-full` puts its bottom at the pill's top; the
                     small ml/mb gaps keep it visually detached. */
                  className="absolute left-full bottom-full ml-2 mb-1 w-56 rounded-lg border border-border bg-popover shadow-lv2 p-2 z-50"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="text-xs text-muted-foreground mb-2 px-1">
                    {t('workspace.updateAvailable', { version: latestVersion })}
                  </div>
                  {/* Primary action: the server updates itself and comes back.
                      Copying the command stays below for anyone who would
                      rather drive it from a terminal. */}
                  <button
                    type="button"
                    onClick={startUpdate}
                    disabled={isUpdating}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-sm text-left
                               hover:bg-hover transition-colors disabled:opacity-60 disabled:cursor-default"
                  >
                    {isUpdating ? (
                      <svg className="w-3.5 h-3.5 flex-shrink-0 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth={4} />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                      </svg>
                    ) : (
                      <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                    )}
                    <span className="flex-1">
                      {isUpdating ? t('workspace.updating') : t('workspace.updateNow')}
                    </span>
                  </button>
                  {/* The restart note and every progress detail now live in
                      UpdateProgressCard; duplicating them here would be a
                      second, shorter-lived copy of the same truth. */}
                  <button
                    type="button"
                    onClick={copyUpgradeCmd}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-sm text-left hover:bg-hover transition-colors"
                  >
                    <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <rect x="9" y="9" width="13" height="13" rx="2" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
                      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
                    </svg>
                    {/* Label now contains the full command name inline
                        (no truncated separate `<code>` block on the
                        right), so it stays fully readable in a 224px
                        popover regardless of locale. */}
                    <span className="flex-1">{t('workspace.copyUpgradeCommand')}</span>
                  </button>
                  <a
                    href={`https://opencockpit.dev/${i18n.language?.startsWith('zh') ? 'zh' : 'en'}/changelog/`}
                    target="_blank"
                    rel="noopener"
                    onClick={() => setUpdatePopoverOpen(false)}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-sm hover:bg-hover transition-colors"
                  >
                    <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                    <span className="flex-1">{t('workspace.viewChangelog')}</span>
                    <svg className="w-3 h-3 flex-shrink-0 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                </div>
              )}
            </div>
          )}
          {!collapsed && (
            <a
              href={`https://opencockpit.dev/${i18n.language?.startsWith('zh') ? 'zh' : 'en'}/docs/get-started/quickstart/`}
              target="_blank"
              rel="noopener"
              className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover transition-colors"
              onClick={(e) => e.stopPropagation()}
              title={t('workspace.help')}
              aria-label={t('workspace.help')}
            >
              {/* Lucide HelpCircle, inline SVG to stay consistent with the
                  rest of this footer (no Lucide React import). */}
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} />
              </svg>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
