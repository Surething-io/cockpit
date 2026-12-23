'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { TabInfo } from './useTabState';
import { isImeKey, ViewSwitcherBar, useLayoutMode, useTouchScreen } from '@cockpit/shared-ui';
import { toast } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { fetchBranches } from '@cockpit/feature-explorer';
import { buildResumeCommand } from '@cockpit/feature-agent';
import { createGitWorktree, openInVscode, openInCursor } from './effect/workspaceClient';
import { Activity } from 'lucide-react';
import { MobileQrButton } from './MobileQrButton';

// ============================================
// TopBar
// ============================================

interface TabManagerTopBarProps {
  initialCwd?: string;
  activeTab?: TabInfo;
  isGitRepo: boolean;
  currentBranch: string | null;
  onOpenWorktree: () => void;
  onOpenAliasManager: () => void;
  onBranchSwitched?: () => void;
}

function VisualStudioCodeIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 100 100" aria-hidden="true">
      <path
        fill="#0065A9"
        d="M96.461 10.796 75.857.876a6.23 6.23 0 0 0-7.107 1.207l-67.451 61.5a4.167 4.167 0 0 0 .004 6.162l5.51 5.009a4.167 4.167 0 0 0 5.32.236l81.228-61.62c2.725-2.067 6.639-.124 6.639 3.297v-.24a6.25 6.25 0 0 0-3.539-5.63Z"
      />
      <path
        fill="#007ACC"
        d="m96.461 89.204-20.604 9.92a6.229 6.229 0 0 1-7.107-1.207l-67.451-61.5a4.167 4.167 0 0 1 .004-6.162l5.51-5.009a4.167 4.167 0 0 1 5.32-.236l81.228 61.62c2.725 2.067 6.639.124 6.639-3.297v.24a6.25 6.25 0 0 0-3.539 5.63Z"
      />
      <path
        fill="#1F9CF0"
        d="M75.858 99.126a6.232 6.232 0 0 1-7.108-1.21c2.306 2.307 6.25.674 6.25-2.588V4.672c0-3.262-3.944-4.895-6.25-2.589a6.232 6.232 0 0 1 7.108-1.21l20.6 9.908A6.25 6.25 0 0 1 100 16.413v67.174a6.25 6.25 0 0 1-3.541 5.633l-20.601 9.906Z"
      />
    </svg>
  );
}

function CursorIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 466.73 532.09"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z" />
    </svg>
  );
}

// ============================================
// BranchSwitchDropdown
// ============================================

function BranchSwitchDropdown({ cwd, currentBranch, onSwitched }: {
  cwd: string;
  currentBranch: string | null;
  onSwitched: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [search, setSearch] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadBranches = useCallback(async () => {
    setLoading(true);
    const exit = await BrowserRuntime.runPromiseExit(fetchBranches(cwd));
    if (exit._tag === 'Success') {
      const data = exit.value;
      const local = data.local ?? [];
      const remote = data.remote ?? [];
      const all = [
        ...local,
        ...remote.filter((b: string) => !local.includes(b.replace(/^origin\//, ''))),
      ];
      setBranches(all);
    } else {
      toast(t('toast.loadBranchFailed'), 'error');
    }
    setLoading(false);
  }, [cwd, t]);

  const handleOpen = useCallback(() => {
    setOpen(true);
    setSearch('');
    loadBranches();
  }, [loadBranches]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        handleClose();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open, handleClose]);

  // Focus the search box when opened
  useEffect(() => {
    if (open) {
      setTimeout(() => searchRef.current?.focus(), 50);
    }
  }, [open]);

  const handleCheckout = async (branch: string) => {
    setSwitching(true);
    const exit = await BrowserRuntime.runPromiseExit(
      createGitWorktree({
        action: 'checkout',
        cwd,
        path: cwd,
        branch,
      })
    );
    if (exit._tag === 'Success') {
      const localBranch = branch.replace(/^origin\//, '');
      toast(t('toast.switchedToBranch', { branch: localBranch }), 'success');
      handleClose();
      onSwitched();
    } else {
      // Extract the innermost cause.message (if it is an HTTP error)
      const failure = exit.cause._tag === 'Fail' ? exit.cause.error : null;
      const inner = failure?.cause;
      const msg =
        inner instanceof Error ? inner.message : t('toast.switchBranchFailed');
      toast(msg, 'error');
    }
    setSwitching(false);
  };

  const filtered = branches.filter(b =>
    b !== currentBranch && b.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={open ? handleClose : handleOpen}
        className="p-1 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors"
        title={t('git.switchBranch')}
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
        </svg>
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 w-64 bg-popover border border-border rounded-lg shadow-lv2 z-50 overflow-hidden">
          {/* Search box */}
          <div className="p-2 border-b border-border">
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('git.searchBranch')}
              className="w-full px-2.5 py-1.5 text-sm bg-muted rounded border-none outline-none"
              onKeyDown={e => {
                if (isImeKey(e)) return;
                if (e.key === 'Escape') handleClose();
              }}
            />
          </div>

          {/* Branch list */}
          <div className="max-h-60 overflow-y-auto p-1">
            {loading ? (
              <div className="text-xs text-muted-foreground text-center py-4">{t('common.loading')}</div>
            ) : filtered.length === 0 ? (
              <div className="text-xs text-muted-foreground text-center py-4">
                {search ? t('git.noMatchingBranches') : t('git.noBranches')}
              </div>
            ) : (
              filtered.map(branch => (
                <button
                  key={branch}
                  onClick={() => handleCheckout(branch)}
                  disabled={switching}
                  className="w-full text-left px-2.5 py-1.5 text-sm rounded hover:bg-hover transition-colors truncate disabled:opacity-50"
                >
                  <span className={branch.startsWith('origin/') ? 'text-muted-foreground' : 'text-foreground'}>
                    {branch}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================
// TabManagerTopBar
// ============================================

export function TabManagerTopBar({
  initialCwd,
  activeTab,
  isGitRepo,
  currentBranch,
  onOpenWorktree,
  onOpenAliasManager,
  onBranchSwitched,
}: TabManagerTopBarProps) {
  const { t } = useTranslation();
  // On a phone (narrow window or touch screen) the desktop-only actions go:
  // VS Code / Cursor open on the server machine, not on the phone in hand.
  const compact = useLayoutMode() === 'compact';
  const touch = useTouchScreen();
  const onPhone = compact || touch;
  // Null (button hidden) until the tab has a session id. `engine` may still be
  // undefined here — a tab reopened from the session list resolves it one
  // round-trip later; buildResumeCommand reads that as claude, same as the rest
  // of the app.
  const resumeCommand = activeTab?.sessionId
    ? buildResumeCommand(activeTab.engine, activeTab.sessionId)
    : null;
  return (
    <div className="border-b border-border bg-card shrink-0">
      <div className="flex items-center justify-between px-4 py-2 relative">
        {/* Left: Logo + project path + Git branch */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <img
              src="/icons/icon-72x72.png"
              alt="Cockpit"
              className="w-6 h-6 cursor-pointer"
              title={t('tabManagerTopBar.copyPageUrl')}
              onClick={() => {
                navigator.clipboard.writeText(window.location.href).then(() => {
                  toast(t('toast.copiedPageUrl'), 'success');
                });
              }}
            />
            {initialCwd ? (
              <>
                <span
                  className="text-sm text-foreground max-w-md truncate cursor-help"
                  data-tooltip={`CWD: ${initialCwd}`}
                >
                  {initialCwd}
                </span>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(initialCwd);
                    toast(t('toast.copiedDirPath'));
                  }}
                  className="p-1 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors"
                  title={t('tabManagerTopBar.copyDirPath')}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                </button>
              </>
            ) : (
              <h1 className="text-lg font-semibold text-foreground">
                Cockpit
              </h1>
            )}
          </div>
          {/* Git branch + Worktree + switch */}
          {isGitRepo && initialCwd && (
            <div className="flex items-center gap-1">
              <button
                onClick={onOpenWorktree}
                className="flex items-center gap-1.5 px-2 py-1.5 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
                title="Git Worktrees"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 17h8m0 0l-4-4m4 4l-4 4M3 7v6a4 4 0 004 4h5" />
                </svg>
                <span className="text-sm">{currentBranch || 'main'}</span>
              </button>
              <BranchSwitchDropdown
                cwd={initialCwd}
                currentBranch={currentBranch}
                onSwitched={() => onBranchSwitched?.()}
              />
            </div>
          )}
        </div>

        {/* Center: view switcher buttons - absolutely positioned at center */}
        <div className="absolute left-1/2 -translate-x-1/2">
          <ViewSwitcherBar />
        </div>

        {/* Right: session-related */}
        <div className="flex items-center gap-2">
          {/* QR code to open this session on a phone (remote access only) */}
          <MobileQrButton cwd={activeTab?.cwd ?? initialCwd} sessionId={activeTab?.sessionId} />
          {/* Reload current project */}
          <button
            onClick={() => window.location.reload()}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.refreshProject')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
          {/* Open in VS Code / Cursor — desktop editors, so not on a phone */}
          {!onPhone && <>
          <button
            onClick={() => {
              if (activeTab?.cwd) {
                BrowserRuntime.runFork(
                  openInVscode(activeTab.cwd).pipe(Effect.orElse(() => Effect.void))
                );
              }
            }}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.openInVSCode')}
          >
            <VisualStudioCodeIcon className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (activeTab?.cwd) {
                BrowserRuntime.runFork(
                  openInCursor(activeTab.cwd).pipe(Effect.orElse(() => Effect.void))
                );
              }
            }}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.openInCursor')}
          >
            <CursorIcon className="w-4 h-4" />
          </button>
          </>}
          {/* Copy resume command button — engine-specific, see buildResumeCommand */}
          {resumeCommand && (
            <button
              onClick={() => {
                navigator.clipboard.writeText(resumeCommand).then(() => {
                  toast(t('toast.copiedCommand', { command: resumeCommand }), 'success');
                });
              }}
              className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
              title={t('chat.copyCommandTooltip', { command: resumeCommand })}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
            </button>
          )}
          {/* Global command aliases */}
          <button
            onClick={onOpenAliasManager}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.aliasesGlobal')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 12h-6m-4 0a8 8 0 1116 0 8 8 0 01-16 0zm4 0h.01" />
            </svg>
          </button>
          {/* Activity: changes `cockpit` commands made, from any caller */}
          <button
            onClick={() => publishTopic(Topics.OpenActivity, {})}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('workspace.activity')}
          >
            <Activity className="w-5 h-5" />
          </button>
          {/* Token stats */}
          <button
            onClick={() => publishTopic(Topics.OpenTokenStats, {})}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.tokenStats')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </button>
          {/* Surething website */}
          <button
            onClick={() => window.open('https://surething.io?from=cockpit', '_blank')}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
            title={t('tabManagerTopBar.openSurething')}
          >
            <img src="https://surething.io/logo.png?from=cockpit" alt="Surething" className="w-5 h-5 rounded-sm" />
          </button>
        </div>
      </div>
    </div>
  );
}
