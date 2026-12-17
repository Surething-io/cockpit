'use client';

import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw, X } from 'lucide-react';
import { DiffUnifiedView, GitFileTree, useGitStatus, type GitFileNode } from '@cockpit/feature-explorer';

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
 */
export function MobileChangesSheet({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { t } = useTranslation();
  const git = useGitStatus({ cwd, addToRecentFiles: noRecentFiles });
  const { fetchStatus, handleStatusFileSelect } = git;

  useEffect(() => { void fetchStatus(); }, [fetchStatus]);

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
  if (git.statusError) tree = <Hint text={git.statusError} />;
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

  let diff;
  if (!selected) diff = <Hint text={t('fileBrowser.selectFileToViewDiff')} />;
  else if (git.statusDiffLoading || !git.statusDiff) diff = <Hint text={t('fileBrowser.loadingDiffContent')} />;
  else diff = (
    <DiffUnifiedView
      key={`${selected.type}:${git.statusDiff.filePath}`}
      oldContent={git.statusDiff.oldContent}
      newContent={git.statusDiff.newContent}
      filePath={git.statusDiff.filePath}
      cwd={cwd}
      compact
    />
  );

  return (
    // `absolute`, not `fixed`: /m's two pages sit on a translateX track twice the
    // screen wide, and a transformed ancestor becomes the containing block of a
    // fixed child — `fixed inset-0` spanned both pages. MobileChat's root is the
    // positioned box, as for the other /m sheets.
    <div className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-2 py-2">
        <div className="min-w-0 flex-1 pl-2">
          <div className="text-sm font-medium">{t('fileBrowser.changesTab')}</div>
          <div className="truncate text-xs text-muted-foreground">
            {cwd.split('/').pop()}
            {git.status ? ` · ${t('fileBrowser.changesSummary', { count: staged + unstaged })}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void fetchStatus()}
          aria-label={t('fileBrowser.refreshChanges')}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <RefreshCw className={`h-5 w-5 ${git.statusLoading ? 'animate-spin' : ''}`} />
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

function SectionTitle({ text }: { text: string }) {
  return <div className="sticky top-0 z-10 bg-card px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">{text}</div>;
}

function Hint({ text }: { text: string }) {
  return <div className="px-4 py-6 text-center text-sm text-muted-foreground">{text}</div>;
}
