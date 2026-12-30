'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, RefreshCw, X } from 'lucide-react';
import { ChangeClassChip, useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';
import { DiffUnifiedView, GitFileTree, GitImageDiffView, formatDateTime, useGitHistory, useGitStatus, type Commit, type FileChange, type GitFileNode } from '@cockpit/feature-explorer';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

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
 * Three views:
 * - local: staged and unstaged work;
 * - compare: the branch comparison, with the defaults of the Explorer history
 *   "Compare" button (useGitHistory.toggleCompareMode): HEAD against
 *   origin/main, uncommitted work included ('worktree' mode);
 * - commits: the current branch's log, a page at a time. Tapping a commit opens
 *   its own files and diffs over the list (CommitPane).
 */
type View = 'local' | 'compare' | 'commits';

// The log always follows what is checked out, so it asks for HEAD by name:
// no branch list to fetch first, and a detached HEAD works too.
const LOG_REF = 'HEAD';

export function MobileChangesSheet({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { t } = useTranslation();
  const git = useGitStatus({ cwd, addToRecentFiles: noRecentFiles });
  const { fetchStatus, handleStatusFileSelect } = git;
  const history = useGitHistory({ cwd, addToRecentFiles: noRecentFiles });
  const { compareMode, toggleCompareMode, refreshCompare, handleSelectCompareFile, loadCommits, setSelectedBranch, setSelectedCommit } = history;
  const [view, setView] = useState<View>('local');
  const showView = useCallback((next: View) => {
    if (next === view) return;
    setView(next);
    if ((next === 'compare') !== compareMode) toggleCompareMode(next === 'compare');
    if (next === 'commits') {
      setSelectedBranch(LOG_REF); // what loadMoreCommits pages through
      loadCommits(LOG_REF);
    }
  }, [view, compareMode, toggleCompareMode, setSelectedBranch, loadCommits]);
  const closeCommit = useCallback(() => setSelectedCommit(null), [setSelectedCommit]);

  useEffect(() => { void fetchStatus(); }, [fetchStatus]);
  const refresh = useCallback(() => {
    if (view === 'commits') loadCommits(LOG_REF);
    else if (view === 'compare') refreshCompare();
    else void fetchStatus();
  }, [view, loadCommits, refreshCompare, fetchStatus]);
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
            {pathBaseName(cwd)}
            {compareMode
              ? ` · ${t('fileBrowser.changesSummary', { count: history.compareFiles.length })}`
              : view === 'local' && git.status ? ` · ${t('fileBrowser.changesSummary', { count: staged + unstaged })}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          aria-label={t('fileBrowser.refreshChanges')}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <RefreshCw className={`h-5 w-5 ${(view === 'commits' ? history.isLoadingCommits : compareMode ? history.isLoadingCompareFiles : git.statusLoading) ? 'animate-spin' : ''}`} />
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
      {/* Local changes ⇄ comparison against origin/main ⇄ commits of the current branch. */}
      <div className="flex flex-shrink-0 gap-1 border-b border-border px-3 py-1.5">
        <Segment active={view === 'local'} label={t('fileBrowser.workingChanges')} onClick={() => showView('local')} />
        <Segment active={view === 'compare'} label={t('fileBrowser.compareWith', { base: history.compareBaseBranch || 'origin/main' })}
          onClick={() => showView('compare')} />
        <Segment active={view === 'commits'} label={t('mobile.commits')} onClick={() => showView('commits')} />
      </div>
      {view === 'commits' ? <CommitList history={history} /> : <TreeOverDiff tree={tree} diff={diff} />}
      {history.selectedCommit && (
        <CommitPane key={history.selectedCommit.hash} commit={history.selectedCommit} history={history} cwd={cwd} onBack={closeCommit} />
      )}
    </div>
  );
}

type GitHistory = ReturnType<typeof useGitHistory>;

/** The current branch's log. Scrolling near the end loads the next page. */
function CommitList({ history }: { history: GitHistory }) {
  const { t } = useTranslation();
  const { commits } = history;
  let body;
  if (history.isLoadingCommits) body = <Hint text={t('fileBrowser.loadingCommits')} />;
  else if (history.commitsFailed) body = <Hint text={t('mobile.loadFailedRetry')} />;
  else if (commits.length === 0) body = <Hint text={t('fileBrowser.noCommits')} />;
  else body = (
    <>
      {commits.map((commit) => (
        <button
          key={commit.hash}
          type="button"
          onClick={() => history.handleSelectCommit(commit)}
          className="block w-full border-b border-border px-3 py-2 text-left active:bg-active"
        >
          <div className="truncate text-sm text-foreground">{commit.subject}</div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            {commit.changeClass && <ChangeClassChip cls={commit.changeClass} />}
            <span className="flex-shrink-0 font-mono text-brand">{commit.shortHash}</span>
            <span className="min-w-0 truncate">{commit.author}</span>
            <span className="ml-auto flex-shrink-0">{commit.relativeDate}</span>
          </div>
        </button>
      ))}
      {history.isLoadingMore && <Hint text="…" />}
      {!history.hasMoreCommits && <Hint text={t('fileBrowser.allLoaded', { count: commits.length })} />}
    </>
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain" onScroll={history.handleCommitListScroll}>
      {body}
    </div>
  );
}

/**
 * One commit's files and diffs, laid over the log so going back finds the list
 * where it was left. Back button, edge swipe and system Back all return to the
 * log, not to the chat.
 */
function CommitPane({ commit, history, cwd, onBack }: { commit: Commit; history: GitHistory; cwd: string; onBack: () => void }) {
  const { t } = useTranslation();
  const { handleSelectHistoryFile, handleSelectCommit } = history;
  const rootRef = useRef<HTMLDivElement>(null);
  useEdgeSwipeBack(rootRef, onBack);
  useHistoryBackClose(onBack);
  const select = useCallback((node: GitFileNode<unknown>) => {
    if (node.file) handleSelectHistoryFile(node.file as FileChange);
  }, [handleSelectHistoryFile]);

  let tree;
  if (history.isLoadingHistoryFiles) tree = <Hint text="…" />;
  else if (history.historyFilesFailed) tree = <Hint text={t('mobile.loadFailedRetry')} />;
  else if (history.historyFiles.length === 0) tree = <Hint text={t('fileBrowser.noChanges')} />;
  else tree = (
    <GitFileTree files={history.historyFileTree} selectedPath={history.historySelectedFile?.path ?? null}
      expandedPaths={history.historyExpandedPaths} onSelect={select} onToggle={history.handleHistoryToggle}
      cwd={cwd} showChanges showChangeClass className="py-1" />
  );

  const file = history.historySelectedFile;
  const fileDiff = history.historyFileDiff;
  let diff;
  if (!file) diff = <Hint text={t('fileBrowser.selectFileToViewDiff')} />;
  else if (history.historyDiffFailed) diff = <Hint text={t('mobile.loadFailedRetry')} />;
  else if (history.isLoadingHistoryDiff || !fileDiff) diff = <Hint text={t('fileBrowser.loadingDiffContent')} />;
  else if (fileDiff.isImage) diff = (
    <GitImageDiffView cwd={cwd} filePath={fileDiff.filePath} oldRev={fileDiff.oldRev} newRev={fileDiff.newRev} />
  );
  else diff = (
    <DiffUnifiedView key={file.path} oldContent={fileDiff.oldContent} newContent={fileDiff.newContent}
      filePath={fileDiff.filePath} cwd={cwd} compact />
  );

  return (
    <div ref={rootRef} className="absolute inset-0 z-20 flex flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-2 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 break-words text-sm font-medium">{commit.subject}</div>
          <div className="truncate text-xs text-muted-foreground">
            <span className="font-mono text-brand">{commit.shortHash}</span>
            {` · ${commit.author} · ${formatDateTime(commit.date)}`}
          </div>
        </div>
        <button
          type="button"
          onClick={() => handleSelectCommit(commit)}
          aria-label={t('fileBrowser.refreshChanges')}
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <RefreshCw className={`h-5 w-5 ${history.isLoadingHistoryFiles ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {commit.body && (
        <div className="max-h-24 flex-shrink-0 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {commit.body}
        </div>
      )}
      <TreeOverDiff tree={tree} diff={diff} />
    </div>
  );
}

function TreeOverDiff({ tree, diff }: { tree: ReactNode; diff: ReactNode }) {
  return (
    <>
      {/* Top: changed files. Capped so the diff below always keeps most of the screen. */}
      <div className="max-h-[38%] min-h-[6rem] flex-shrink-0 overflow-y-auto overflow-x-hidden overscroll-contain border-b border-border">
        {tree}
      </div>
      {/* Bottom: the selected file's diff. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {diff}
      </div>
    </>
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
