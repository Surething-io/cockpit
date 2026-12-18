'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { RefreshCw, X } from 'lucide-react';
import { DiffUnifiedView, GitFileTree, useGitHistory, useGitStatus, type FileChange, type GitFileNode } from '@cockpit/feature-explorer';

// The hook records opened files for the desktop "recent" tab; /m has none.
const noRecentFiles = async () => {};

type FileEntry = Parameters<ReturnType<typeof useGitStatus>['handleStatusFileSelect']>[0];

/**
 * Project git changes on /m: the changed-file tree on top, the selected file's
 * diff below — a phone has no room for the desktop's side-by-side panes.
 *
 * Read-only on purpose: staging and discarding stay on the desktop, where the
 * whole change is in view. Same data and tree as the Explorer "Changes" tab
 * (useGitStatus / GitFileTree), and the diff is the single-column unified view,
 * compacted to the changed lines since a phone cannot afford full files.
 *
 * The toggle switches to the branch comparison, with the defaults of the
 * Explorer history "Compare" button (useGitHistory.toggleCompareMode): HEAD
 * against origin/main, uncommitted work included ('worktree' mode).
 */
export function MobileChangesSheet({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { t } = useTranslation();
  const git = useGitStatus({ cwd, addToRecentFiles: noRecentFiles });
  const { fetchStatus, handleStatusFileSelect } = git;
  const history = useGitHistory({ cwd, addToRecentFiles: noRecentFiles });
  const { compareMode, toggleCompareMode, refreshCompare, handleSelectCompareFile } = history;

  useEffect(() => { void fetchStatus(); }, [fetchStatus]);
  const refresh = useCallback(() => {
    if (compareMode) refreshCompare();
    else void fetchStatus();
  }, [compareMode, refreshCompare, fetchStatus]);
  const selectCompare = useCallback((node: GitFileNode<unknown>) => {
    if (node.file) handleSelectCompareFile(node.file as FileChange);
  }, [handleSelectCompareFile]);
  // Swipe right from the left edge = the ✕.
  const rootRef = useRef<HTMLDivElement>(null);
  useEdgeSwipeBack(rootRef, onClose);
  // Android back gesture / system Back = the ✕ as well.
  useHistoryBackClose(onClose);

  const select = useCallback((type: 'staged' | 'unstaged') => (node: GitFileNode<unknown>) => {
    if (node.file) handleStatusFileSelect(node.file as FileEntry, type);
  }, [handleStatusFileSelect]);
  const selectStaged = select('staged');
  const selectUnstaged = select('unstaged');

  const staged = git.status?.staged.length ?? 0;
  const unstaged = git.status?.unstaged.length ?? 0;
  const selected = git.statusSelectedFile;
  const selectedPath = (type: 'staged' | 'unstaged') => (selected?.type === type ? selected.file.path : null);

  let tree;
  if (compareMode) {
    if (history.isLoadingCompareFiles) tree = <Hint text="…" />;
    else if (history.compareFiles.length === 0) tree = <Hint text={t('fileBrowser.noChanges')} />;
    else tree = (
      <GitFileTree files={history.compareFileTree} selectedPath={history.compareSelectedFile?.path ?? null}
        expandedPaths={history.compareExpandedPaths} onSelect={selectCompare} onToggle={history.handleCompareToggle}
        cwd={cwd} showChanges showChangeClass className="py-1" />
    );
  } else if (git.statusError) tree = <Hint text={git.statusError} />;
  else if (!git.status) tree = <Hint text="…" />;
  else if (staged + unstaged === 0) tree = <Hint text={t('fileBrowser.noChanges')} />;
  else tree = (
    <>
      {staged > 0 && (
        <>
          <SectionTitle text={t('fileBrowser.stagingArea', { count: staged })} />
          <GitFileTree files={git.stagedTree} selectedPath={selectedPath('staged')} expandedPaths={git.stagedExpandedPaths}
            onSelect={selectStaged} onToggle={git.handleStagedToggle} cwd={cwd} showChanges showChangeClass className="py-1" />
        </>
      )}
      {unstaged > 0 && (
        <>
          <SectionTitle text={t('fileBrowser.workspace', { count: unstaged })} />
          <GitFileTree files={git.unstagedTree} selectedPath={selectedPath('unstaged')} expandedPaths={git.unstagedExpandedPaths}
            onSelect={selectUnstaged} onToggle={git.handleUnstagedToggle} cwd={cwd} showChanges showChangeClass className="py-1" />
        </>
      )}
    </>
  );

  const shown = compareMode
    ? { key: history.compareSelectedFile?.path, loading: history.isLoadingCompareDiff, diff: history.compareFileDiff }
    : { key: selected && `${selected.type}:${selected.file.path}`, loading: git.statusDiffLoading, diff: git.statusDiff };

  let diff;
  if (!shown.key) diff = <Hint text={t('fileBrowser.selectFileToViewDiff')} />;
  else if (shown.loading || !shown.diff) diff = <Hint text={t('fileBrowser.loadingDiffContent')} />;
  else diff = (
    <DiffUnifiedView
      key={shown.key}
      oldContent={shown.diff.oldContent}
      newContent={shown.diff.newContent}
      filePath={shown.diff.filePath}
      cwd={cwd}
      compact
    />
  );

  return (
    // `absolute`, not `fixed`: /m's two pages sit on a translateX track twice the
    // screen wide, and a transformed ancestor becomes the containing block of a
    // fixed child — `fixed inset-0` spanned both pages. MobileChat's root is the
    // positioned box, as for the other /m sheets.
    <div ref={rootRef} className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-2 py-2">
        <div className="min-w-0 flex-1 pl-2">
          <div className="text-sm font-medium">{t('fileBrowser.changesTab')}</div>
          <div className="truncate text-xs text-muted-foreground">
            {cwd.split('/').pop()}
            {compareMode
              ? ` · ${t('fileBrowser.changesSummary', { count: history.compareFiles.length })}`
              : git.status ? ` · ${t('fileBrowser.changesSummary', { count: staged + unstaged })}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          aria-label={t('fileBrowser.refreshChanges')}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <RefreshCw className={`h-5 w-5 ${(compareMode ? history.isLoadingCompareFiles : git.statusLoading) ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      {/* Local changes ⇄ comparison against origin/main. */}
      <div className="flex flex-shrink-0 gap-1 border-b border-border px-3 py-1.5">
        <Segment active={!compareMode} label={t('fileBrowser.workingChanges')} onClick={() => compareMode && toggleCompareMode(false)} />
        <Segment active={compareMode} label={t('fileBrowser.compareWith', { base: history.compareBaseBranch || 'origin/main' })}
          onClick={() => !compareMode && toggleCompareMode(true)} />
      </div>
      {/* Top: changed files. Capped so the diff below always keeps most of the screen. */}
      <div className="max-h-[38%] min-h-[6rem] flex-shrink-0 overflow-y-auto overflow-x-hidden overscroll-contain border-b border-border">
        {tree}
      </div>
      {/* Bottom: the selected file's diff. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {diff}
      </div>
    </div>
  );
}

function Segment({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-w-0 flex-1 truncate rounded-md px-2 py-1 text-xs ${active ? 'bg-active font-medium text-foreground' : 'text-muted-foreground'}`}
    >
      {label}
    </button>
  );
}

function SectionTitle({ text }: { text: string }) {
  return <div className="sticky top-0 z-10 bg-card px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">{text}</div>;
}

function Hint({ text }: { text: string }) {
  return <div className="px-4 py-6 text-center text-sm text-muted-foreground">{text}</div>;
}
