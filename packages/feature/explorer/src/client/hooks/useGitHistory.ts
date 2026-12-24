import { useState, useCallback, useRef, useMemo } from 'react';
import { buildGitFileTree, collectGitTreeDirPaths, type GitFileNode } from '../GitFileTree';
import type { Branch, Commit, FileChange, FileDiff } from '../fileBrowser/types';
import { COMMITS_PER_PAGE } from '../fileBrowser/utils';
import i18n from '@cockpit/shared-i18n';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import {
  fetchBranches,
  fetchCommits,
  fetchCommitDiff,
  fetchBranchDiff,
  type BranchDiffMode,
} from '../effect/gitClient';

interface UseGitHistoryOptions {
  cwd: string;
  addToRecentFiles: (path: string) => Promise<void>;
}

export function useGitHistory({ cwd, addToRecentFiles }: UseGitHistoryOptions) {
  const [branches, setBranches] = useState<Branch | null>(null);
  const [selectedBranch, setSelectedBranch] = useState<string>('');
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<Commit | null>(null);
  const [historyFiles, setHistoryFiles] = useState<FileChange[]>([]);
  const [historyFileTree, setHistoryFileTree] = useState<GitFileNode<unknown>[]>([]);
  const [historyExpandedPaths, setHistoryExpandedPaths] = useState<Set<string>>(new Set());
  const [historySelectedFile, setHistorySelectedFile] = useState<FileChange | null>(null);
  const [historyFileDiff, setHistoryFileDiff] = useState<FileDiff | null>(null);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreCommits, setHasMoreCommits] = useState(true);
  const [isLoadingHistoryFiles, setIsLoadingHistoryFiles] = useState(false);
  const [isLoadingHistoryDiff, setIsLoadingHistoryDiff] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  // A failed load must not read as "no commits" / "no changes".
  const [commitsFailed, setCommitsFailed] = useState(false);
  const [historyFilesFailed, setHistoryFilesFailed] = useState(false);
  const [historyDiffFailed, setHistoryDiffFailed] = useState(false);
  // Latest-request guards. Over a phone link replies can arrive out of order,
  // and a late one must not land under the commit or file picked after it.
  const commitsRequestRef = useRef(0);
  const historyFilesRequestRef = useRef(0);
  const historyDiffRequestRef = useRef(0);
  const commitListRef = useRef<HTMLDivElement>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  // Branch comparison mode
  // HEAD end is always the real git HEAD (branches.current); only the base end is user-selectable.
  const [compareMode, setCompareMode] = useState(false);
  const [upstreamBranch, setUpstreamBranch] = useState<string>(''); // Upstream of the current branch
  const [compareBaseBranch, setCompareBaseBranch] = useState<string>(''); // Base branch to compare HEAD against
  const [compareFiles, setCompareFiles] = useState<FileChange[]>([]);
  const [compareFileTree, setCompareFileTree] = useState<GitFileNode<unknown>[]>([]);
  // Track only user-collapsed directories (blacklist), same as useGitStatus:
  // a worktree-mode refresh rebuilds the tree on every file-watcher event, and
  // an expanded-set whitelist cannot tell "collapsed by the user" from "newly
  // appeared", so every refresh re-expanded what the user had folded.
  const [compareCollapsedPaths, setCompareCollapsedPaths] = useState<Set<string>>(new Set());
  const [compareSelectedFile, setCompareSelectedFile] = useState<FileChange | null>(null);
  const [compareFileDiff, setCompareFileDiff] = useState<FileDiff | null>(null);
  const [isLoadingCompareFiles, setIsLoadingCompareFiles] = useState(false);
  const [isLoadingCompareDiff, setIsLoadingCompareDiff] = useState(false);
  /** 'worktree' (default) folds uncommitted work into the comparison; 'head'
   *  is the committed-only, GitHub-style diff. See branch-diff.ts. */
  const [compareDiffMode, setCompareDiffModeState] = useState<BranchDiffMode>('worktree');

  // The file watcher refreshes the comparison through a callback created once
  // (deps [cwd]), so every value it needs is read from a ref rather than closed
  // over — otherwise a refresh would keep using the first render's base branch.
  const compareModeRef = useRef(compareMode);
  compareModeRef.current = compareMode;
  const compareDiffModeRef = useRef(compareDiffMode);
  compareDiffModeRef.current = compareDiffMode;
  const compareBaseBranchRef = useRef(compareBaseBranch);
  compareBaseBranchRef.current = compareBaseBranch;
  const compareSelectedFileRef = useRef(compareSelectedFile);
  compareSelectedFileRef.current = compareSelectedFile;

  const loadBranches = useCallback(() => {
    setIsLoadingBranches(true);
    setHistoryError(null);
    BrowserRuntime.runPromise(
      fetchBranches(cwd).pipe(
        Effect.match({
          onSuccess: (data) => {
            if (data.local && data.current) {
              setBranches(data as Branch);
              setSelectedBranch(data.current);
              if (data.upstream) setUpstreamBranch(data.upstream);
            } else {
              setHistoryError(i18n.t('git.cannotGetBranches'));
              setBranches(null);
            }
          },
          onFailure: (err) => {
            console.error(err);
            if (err._tag === 'NotFoundError') {
              setHistoryError(i18n.t('git.notGitRepo'));
            } else {
              setHistoryError(i18n.t('git.getBranchesFailed'));
            }
            setBranches(null);
          },
        })
      )
    ).finally(() => setIsLoadingBranches(false));
  }, [cwd]);

  const loadCommits = useCallback((branch: string) => {
    const request = ++commitsRequestRef.current;
    // The selection is cleared below, so its replies are stale too.
    historyFilesRequestRef.current++;
    historyDiffRequestRef.current++;
    setIsLoadingHistoryFiles(false);
    setIsLoadingHistoryDiff(false);
    setIsLoadingMore(false);
    setIsLoadingCommits(true);
    setCommitsFailed(false);
    setSelectedCommit(null);
    setHistoryFiles([]);
    setHistoryFileTree([]);
    setHistorySelectedFile(null);
    setHistoryFileDiff(null);
    setHasMoreCommits(true);
    BrowserRuntime.runPromise(
      fetchCommits(cwd, branch, COMMITS_PER_PAGE).pipe(
        Effect.match({
          onSuccess: (data) => {
            if (request !== commitsRequestRef.current) return;
            const newCommits = (data.commits || []) as Commit[];
            setCommits(newCommits);
            setHasMoreCommits(newCommits.length >= COMMITS_PER_PAGE);
          },
          onFailure: (err) => {
            console.error(err);
            if (request === commitsRequestRef.current) setCommitsFailed(true);
          },
        })
      )
    ).finally(() => {
      if (request === commitsRequestRef.current) setIsLoadingCommits(false);
    });
  }, [cwd]);

  const loadMoreCommits = useCallback(() => {
    if (isLoadingMore || !hasMoreCommits || !selectedBranch) return;

    const request = commitsRequestRef.current;
    setIsLoadingMore(true);
    const offset = commits.length;

    BrowserRuntime.runPromise(
      fetchCommits(cwd, selectedBranch, COMMITS_PER_PAGE, offset).pipe(
        Effect.match({
          onSuccess: (data) => {
            // The list was reloaded meanwhile: this page belongs to the old one.
            if (request !== commitsRequestRef.current) return;
            const newCommits = (data.commits || []) as Commit[];
            if (newCommits.length > 0) {
              setCommits(prev => [...prev, ...newCommits]);
            }
            setHasMoreCommits(newCommits.length >= COMMITS_PER_PAGE);
          },
          onFailure: (err) => {
            console.error(err);
          },
        })
      )
    ).finally(() => {
      if (request === commitsRequestRef.current) setIsLoadingMore(false);
    });
  }, [cwd, selectedBranch, commits.length, isLoadingMore, hasMoreCommits]);

  const handleCommitListScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const target = e.target as HTMLDivElement;
    const { scrollTop, scrollHeight, clientHeight } = target;
    if (scrollHeight - scrollTop - clientHeight < 100) {
      loadMoreCommits();
    }
  }, [loadMoreCommits]);

  const handleSelectCommit = useCallback((commit: Commit) => {
    const request = ++historyFilesRequestRef.current;
    historyDiffRequestRef.current++;
    setSelectedCommit(commit);
    setHistoryFiles([]);
    setHistoryFileTree([]);
    setHistoryFilesFailed(false);
    setHistorySelectedFile(null);
    setHistoryFileDiff(null);
    setIsLoadingHistoryDiff(false);
    setIsLoadingHistoryFiles(true);
    BrowserRuntime.runPromise(
      fetchCommitDiff(cwd, commit.hash).pipe(
        Effect.match({
          onSuccess: (data) => {
            if (request !== historyFilesRequestRef.current) return;
            const fileList = (data.files || []) as FileChange[];
            setHistoryFiles(fileList);
            const tree = buildGitFileTree(fileList);
            setHistoryFileTree(tree);
            setHistoryExpandedPaths(new Set(collectGitTreeDirPaths(tree)));
          },
          onFailure: (err) => {
            console.error(err);
            if (request === historyFilesRequestRef.current) setHistoryFilesFailed(true);
          },
        })
      )
    ).finally(() => {
      if (request === historyFilesRequestRef.current) setIsLoadingHistoryFiles(false);
    });
  }, [cwd]);

  const handleSelectHistoryFile = useCallback((file: FileChange) => {
    if (!selectedCommit) return;
    const request = ++historyDiffRequestRef.current;
    setHistorySelectedFile(file);
    setHistoryFileDiff(null);
    setHistoryDiffFailed(false);
    addToRecentFiles(file.path);
    setIsLoadingHistoryDiff(true);
    BrowserRuntime.runPromise(
      fetchCommitDiff(cwd, selectedCommit.hash, file.path).pipe(
        Effect.match({
          onSuccess: (data) => {
            if (request === historyDiffRequestRef.current) setHistoryFileDiff(data as unknown as FileDiff);
          },
          onFailure: (err) => {
            console.error(err);
            if (request === historyDiffRequestRef.current) setHistoryDiffFailed(true);
          },
        })
      )
    ).finally(() => {
      if (request === historyDiffRequestRef.current) setIsLoadingHistoryDiff(false);
    });
  }, [cwd, selectedCommit, addToRecentFiles]);

  const handleHistoryToggle = useCallback((path: string) => {
    setHistoryExpandedPaths(prev => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  // Load the file list for branch comparison
  const loadCompareFiles = useCallback((baseBranch: string, mode?: BranchDiffMode) => {
    setIsLoadingCompareFiles(true);
    setCompareSelectedFile(null);
    setCompareFileDiff(null);
    BrowserRuntime.runPromise(
      fetchBranchDiff(cwd, baseBranch, undefined, mode ?? compareDiffModeRef.current).pipe(
        Effect.match({
          onSuccess: (data) => {
            const fileList = (data.files || []) as FileChange[];
            setCompareFiles(fileList);
            const tree = buildGitFileTree(fileList);
            setCompareFileTree(tree);
            setCompareCollapsedPaths(new Set());
          },
          onFailure: (err) => {
            console.error(err);
          },
        })
      )
    ).finally(() => setIsLoadingCompareFiles(false));
  }, [cwd]);

  // Select a comparison file to view its diff
  const handleSelectCompareFile = useCallback((file: FileChange) => {
    setCompareSelectedFile(file);
    addToRecentFiles(file.path);
    setIsLoadingCompareDiff(true);
    BrowserRuntime.runPromise(
      fetchBranchDiff(cwd, compareBaseBranch, file.path, compareDiffModeRef.current).pipe(
        Effect.match({
          onSuccess: (data) => setCompareFileDiff(data as unknown as FileDiff),
          onFailure: (err) => {
            console.error(err);
          },
        })
      )
    ).finally(() => setIsLoadingCompareDiff(false));
  }, [cwd, compareBaseBranch, addToRecentFiles]);

  /**
   * Re-pull the comparison after the working tree changed. Only meaningful in
   * worktree mode — a committed-only diff cannot move while nobody commits,
   * and refetching it on every keystroke-triggered save would be pure noise.
   *
   * Unlike loadCompareFiles this keeps the current selection: the user is
   * usually staring at one file's diff while an agent edits it, and dropping
   * the selection on every save would make that pane unusable.
   */
  const refreshCompare = useCallback(() => {
    if (!compareModeRef.current) return;
    if (compareDiffModeRef.current !== 'worktree') return;
    const baseBranch = compareBaseBranchRef.current;
    if (!baseBranch) return;

    BrowserRuntime.runPromise(
      fetchBranchDiff(cwd, baseBranch, undefined, 'worktree').pipe(
        Effect.match({
          onSuccess: (data) => {
            const fileList = (data.files || []) as FileChange[];
            setCompareFiles(fileList);
            const tree = buildGitFileTree(fileList);
            setCompareFileTree(tree);
            // Fold state is untouched: compareExpandedPaths is derived as
            // (all dirs − user-collapsed), so new dirs start expanded and a
            // refresh cannot reopen a folder the user collapsed.
          },
          onFailure: (err) => console.error(err),
        })
      )
    );

    const selected = compareSelectedFileRef.current;
    if (!selected) return;
    BrowserRuntime.runPromise(
      fetchBranchDiff(cwd, baseBranch, selected.path, 'worktree').pipe(
        Effect.match({
          onSuccess: (data) => setCompareFileDiff(data as unknown as FileDiff),
          onFailure: (err) => console.error(err),
        })
      )
    );
  }, [cwd]);

  /** Switch the comparison between committed-only and working-tree. */
  const setCompareDiffMode = useCallback((mode: BranchDiffMode) => {
    if (compareDiffModeRef.current === mode) return;
    compareDiffModeRef.current = mode;
    setCompareDiffModeState(mode);
    const baseBranch = compareBaseBranchRef.current;
    if (compareModeRef.current && baseBranch) loadCompareFiles(baseBranch, mode);
  }, [loadCompareFiles]);

  const compareExpandedPaths = useMemo(() => {
    const expanded = new Set<string>(collectGitTreeDirPaths(compareFileTree));
    for (const p of compareCollapsedPaths) expanded.delete(p);
    return expanded;
  }, [compareFileTree, compareCollapsedPaths]);

  // Toggle directory expansion in comparison mode
  const handleCompareToggle = useCallback((path: string) => {
    setCompareCollapsedPaths(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path); // user re-expands
      else next.add(path);                   // user collapses
      return next;
    });
  }, []);

  // Toggle comparison mode
  // HEAD end is always branches.current (read-only); only base end is selectable.
  const toggleCompareMode = useCallback((enabled: boolean) => {
    setCompareMode(enabled);
    if (enabled) {
      const baseBranch = 'origin/main';
      setCompareBaseBranch(baseBranch);
      loadCompareFiles(baseBranch);
    } else {
      setCompareFiles([]);
      setCompareFileTree([]);
      setCompareSelectedFile(null);
      setCompareFileDiff(null);
      setCompareBaseBranch('');
    }
  }, [upstreamBranch, loadCompareFiles]);

  const handleCommitInfoMouseMove = useCallback((e: React.MouseEvent) => {
    setTooltipPos({ x: e.clientX, y: e.clientY });
  }, []);

  const handleCommitInfoMouseLeave = useCallback(() => {
    setTooltipPos(null);
  }, []);

  return {
    branches,
    selectedBranch,
    setSelectedBranch,
    commits,
    setCommits,
    selectedCommit,
    setSelectedCommit,
    historyFiles,
    historyFileTree,
    historyExpandedPaths,
    historySelectedFile,
    historyFileDiff,
    isLoadingBranches,
    isLoadingCommits,
    isLoadingMore,
    hasMoreCommits,
    setHasMoreCommits,
    isLoadingHistoryFiles,
    isLoadingHistoryDiff,
    historyError,
    commitsFailed,
    historyFilesFailed,
    historyDiffFailed,
    commitListRef,
    tooltipPos,
    loadBranches,
    loadCommits,
    loadMoreCommits,
    handleCommitListScroll,
    handleSelectCommit,
    handleSelectHistoryFile,
    handleHistoryToggle,
    handleCommitInfoMouseMove,
    handleCommitInfoMouseLeave,
    // Branch comparison mode
    compareMode,
    toggleCompareMode,
    compareBaseBranch,
    setCompareBaseBranch,
    upstreamBranch,
    compareFiles,
    compareFileTree,
    compareExpandedPaths,
    compareSelectedFile,
    compareFileDiff,
    isLoadingCompareFiles,
    isLoadingCompareDiff,
    handleSelectCompareFile,
    handleCompareToggle,
    loadCompareFiles,
    compareDiffMode,
    setCompareDiffMode,
    refreshCompare,
  };
}
