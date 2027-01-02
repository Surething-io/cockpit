'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeKey, MODAL_SHELL_CLASS, MODAL_CARD_GRID_CLASS } from '@cockpit/shared-ui';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import {
  loadSessionProjects,
  loadSessionsByProject,
} from './effect/workspaceClient';
import { FolderPicker } from './FolderPicker';
import { SessionTitle, EngineBadge, SessionNumberBadge, type SessionListItem } from '@cockpit/feature-agent';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// The picker is one column of names, so the full-width board would be mostly
// empty space; it gets its own compact shell, never wider than the board (so
// it keeps clear of the sidebar the same way), with the same narrow floor as
// the shared shells (modalShell.ts) — without it a phone got a 0px picker.
// Written out in full: Tailwind only sees literal class names.
const FOLDER_PICKER_SHELL_CLASS =
  'relative w-full max-w-[min(42rem,max(calc((100vw_-_28rem)*0.9),min(100vw_-_2rem,30rem)))] h-[min(70dvh,36rem)] mx-4 bg-card rounded-lg shadow-lv3 flex flex-col overflow-hidden';

/** Rows come straight from /api/sessions/projects/[encodedPath]. */
type SessionInfo = SessionListItem;

interface ProjectInfo {
  name: string;
  fullPath: string;
  encodedPath: string;
  sessionCount: number;
}

interface ProjectState {
  isExpanded: boolean;
  isLoading: boolean;
  sessions: SessionInfo[];
  error: string | null;
}

interface SessionBrowserProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSession?: (cwd: string, sessionId: string) => void;
  onAddProject?: (cwd: string) => void;
  sessionNumbers?: Record<string, string>;
  projectNumbers?: Record<string, number>;
}

export function SessionBrowser({ isOpen, onClose, onSelectSession, onAddProject, sessionNumbers = {}, projectNumbers = {} }: SessionBrowserProps) {
  const { t } = useTranslation();
  const [isPickingFolder, setIsPickingFolder] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectStates, setProjectStates] = useState<Record<string, ProjectState>>({});
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchKeyword, setSearchKeyword] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Load project list
  const loadProjects = useCallback(async () => {
    setIsLoadingProjects(true);
    setError(null);
    // Reset all project states (collapse all)
    setProjectStates({});
    const exit = await BrowserRuntime.runPromiseExit(loadSessionProjects<ProjectInfo>());
    if (exit._tag === 'Success') {
      setProjects(exit.value as ProjectInfo[]);
    } else {
      setError('Failed to load projects');
    }
    setIsLoadingProjects(false);
  }, []);

  // Load session list for a specific project
  const loadProjectSessions = useCallback(async (encodedPath: string) => {
    setProjectStates(prev => ({
      ...prev,
      [encodedPath]: {
        ...prev[encodedPath],
        isExpanded: true,
        isLoading: true,
        sessions: [],
        error: null,
      },
    }));

    const exit = await BrowserRuntime.runPromiseExit(loadSessionsByProject<SessionInfo>(encodedPath));
    if (exit._tag === 'Success') {
      setProjectStates(prev => ({
        ...prev,
        [encodedPath]: {
          ...prev[encodedPath],
          isLoading: false,
          sessions: exit.value as SessionInfo[],
        },
      }));
    } else {
      setProjectStates(prev => ({
        ...prev,
        [encodedPath]: {
          ...prev[encodedPath],
          isLoading: false,
          error: 'Failed to load sessions',
        },
      }));
    }
  }, []);

  // Toggle project expand/collapse state
  const toggleProject = useCallback((encodedPath: string) => {
    const currentState = projectStates[encodedPath];

    if (currentState?.isExpanded) {
      // Collapse
      setProjectStates(prev => ({
        ...prev,
        [encodedPath]: {
          ...prev[encodedPath],
          isExpanded: false,
        },
      }));
    } else {
      // Expand and load (if not already loaded)
      if (!currentState?.sessions?.length) {
        loadProjectSessions(encodedPath);
      } else {
        setProjectStates(prev => ({
          ...prev,
          [encodedPath]: {
            ...prev[encodedPath],
            isExpanded: true,
          },
        }));
      }
    }
  }, [projectStates, loadProjectSessions]);

  useEffect(() => {
    if (isOpen) {
      setIsPickingFolder(false);
      loadProjects();
      // Focus and select the retained keyword so typing replaces it
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 100);
    }
  }, [isOpen, loadProjects]);

  const handleFolderPicked = useCallback((folder: string) => {
    onAddProject?.(folder);
    onClose();
  }, [onAddProject, onClose]);

  // ESC backs out of the folder picker first, then closes the board
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key !== 'Escape' || !isOpen) return;
      if (isPickingFolder) setIsPickingFolder(false);
      else onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isPickingFolder, onClose]);

  const handleSessionClick = (cwd: string, session: SessionInfo) => {
    // Extract sessionId from sessionPath (filename without .jsonl)
    const fileName = pathBaseName(session.path);
    const sessionId = session.sessionId || fileName.replace('.jsonl', '');

    // Use onSelectSession callback if provided; otherwise notify parent Workspace to open
    if (onSelectSession) {
      onSelectSession(cwd, sessionId);
    } else {
      publishTopic(Topics.OpenProject, { cwd, sessionId });
    }
  };

  const formatDate = (isoString: string) => {
    const date = new Date(isoString);
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-scrim"
        onClick={onClose}
      />

      {/* Modal */}
      <div className={isPickingFolder ? FOLDER_PICKER_SHELL_CLASS : MODAL_SHELL_CLASS}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          {isPickingFolder ? (
            <button
              onClick={() => setIsPickingFolder(false)}
              className="flex items-center gap-1 text-sm font-medium text-foreground hover:text-brand transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              {t('folderPicker.title')}
            </button>
          ) : (
            <h2 className="text-sm font-medium text-foreground">
              {t('sessions.projectList')}
            </h2>
          )}
          <div className="flex items-center gap-3">
            {!isPickingFolder && (
            <div className="relative">
              <input
                ref={searchInputRef}
                type="text"
                placeholder={t('workspace.searchProjectPath')}
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                className="px-2 py-1 pr-6 text-xs border border-border rounded bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
              />
              {searchKeyword && (
                <button
                  onClick={() => {
                    setSearchKeyword('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-foreground-subtle hover:text-foreground rounded-sm transition-colors"
                  title={t('fileBrowser.clear')}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
            )}
            {onAddProject && !isPickingFolder && (
              <button
                onClick={() => setIsPickingFolder(true)}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-hover transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m3-3H9m-4 7h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
                {t('sessions.openFolder')}
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1 text-foreground-subtle hover:text-foreground hover:bg-hover rounded transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {isPickingFolder ? (
          <FolderPicker onPick={handleFolderPicked} />
        ) : (
        <div className="flex-1 overflow-y-auto p-4">
          {isLoadingProjects && (
            <div className="flex items-center justify-center h-full">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span>{t('workspace.loadingProjects')}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center justify-center h-full">
              <div className="text-xs text-red-11">{error}</div>
            </div>
          )}

          {!isLoadingProjects && !error && projects.length === 0 && (
            <div className="flex items-center justify-center h-full">
              <div className="text-xs text-muted-foreground">{t('workspace.projectNotFound')}</div>
            </div>
          )}

          {!isLoadingProjects && !error && projects
            .filter((project) => project.fullPath.toLowerCase().includes(searchKeyword.toLowerCase()))
            .map((project) => {
            const state = projectStates[project.encodedPath] || { isExpanded: false, isLoading: false, sessions: [], error: null };
            const projectNumber = projectNumbers[project.fullPath];

            return (
              <div key={project.encodedPath} className="mb-3">
                {/* Project Header (Clickable) */}
                <button
                  onClick={() => toggleProject(project.encodedPath)}
                  className="w-full flex items-center gap-2 p-2 rounded hover:bg-hover transition-colors text-left"
                >
                  {/* Expand/Collapse Icon */}
                  <svg
                    className={`w-3 h-3 text-muted-foreground transition-transform ${state.isExpanded ? 'rotate-90' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>

                  {/* Folder Icon */}
                  <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                  </svg>

                  {/* Project Path */}
                  {projectNumber && <SessionNumberBadge projectNumber={projectNumber} />}
                  <span className="flex-1 text-xs font-medium text-foreground truncate" data-tooltip={project.fullPath}>
                    {project.fullPath}
                  </span>

                  {/* Session Count */}
                  <span className="text-xs text-muted-foreground">
                    ({project.sessionCount})
                  </span>
                </button>

                {/* Sessions (when expanded) */}
                {state.isExpanded && (
                  <div className="ml-6 mt-2">
                    {state.isLoading && (
                      <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
                        <svg className="animate-spin h-3 w-3" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                        <span>{t('sessions.loadingSessions')}</span>
                      </div>
                    )}

                    {state.error && (
                      <div className="p-3 text-xs text-red-11">{state.error}</div>
                    )}

                    {!state.isLoading && !state.error && (
                      <div className={MODAL_CARD_GRID_CLASS}>
                        {state.sessions.map((session) => {
                          const fileName = pathBaseName(session.path);
                          const sessionId = session.sessionId || fileName.replace('.jsonl', '');
                          const number = sessionNumbers[`${project.fullPath}\n${sessionId}`];
                          const [mappedProjectNumber, sessionNumber] = number?.split('.') ?? [];
                          return (
                          <div
                            key={session.path}
                            onClick={() => handleSessionClick(project.fullPath, session)}
                            className="group/session-title p-3 rounded border border-border hover:border-brand hover:shadow-lv2 cursor-pointer transition-all"
                          >
                            {/* Session Title + Engine Badge */}
                            <div className="flex items-center gap-1.5 mb-1">
                              <EngineBadge engine={session.engine} />
                              <h4 className="flex flex-1 min-w-0 items-center gap-1 text-xs font-medium text-foreground">
                                <SessionTitle cwd={project.fullPath} sessionId={session.sessionId || pathBaseName(session.path).replace(/\.jsonl$/, '')} title={session.title} titleRevision={session.titleRevision} />
                              </h4>
                              {number && <SessionNumberBadge projectNumber={mappedProjectNumber} sessionNumber={sessionNumber} bot={session.bot} className="ml-auto" />}
                            </div>

                            {/* Session Time */}
                            <div className="text-xs text-muted-foreground mb-2">
                              {formatDate(session.modifiedAt)}
                            </div>

                            {/* Messages Preview */}
                            <div className="space-y-0.5 text-xs">
                              {/* First Messages */}
                              {session.firstMessages.map((msg, idx) => (
                                <div
                                  key={`first-${idx}`}
                                  className="text-foreground truncate"
                                  data-tooltip={msg}
                                >
                                  <span className="text-foreground-subtle mr-1">•</span>
                                  {msg}
                                </div>
                              ))}

                              {/* Separator if there are last messages */}
                              {session.lastMessages.length > 0 && (
                                <div className="text-foreground-subtle text-center py-0.5">
                                  ···
                                </div>
                              )}

                              {/* Last Messages */}
                              {session.lastMessages.map((msg, idx) => (
                                <div
                                  key={`last-${idx}`}
                                  className="text-foreground truncate"
                                  data-tooltip={msg}
                                >
                                  <span className="text-foreground-subtle mr-1">•</span>
                                  {msg}
                                </div>
                              ))}
                            </div>
                          </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        )}
      </div>
    </div>
  );
}
