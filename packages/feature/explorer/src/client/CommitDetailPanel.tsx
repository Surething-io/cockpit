'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { DiffView, DiffUnifiedView, HtmlPreviewModal, InteractiveMarkdownPreview } from '@cockpit/feature-explorer';
import { DiffDensityToggle } from './DiffDensityToggle';
import { DiffViewModeToggle } from './DiffViewModeToggle';
import { ChangeSummaryBar, GitFileTree, buildGitFileTree, collectGitTreeDirPaths, type GitFileNode } from './GitFileTree';
import { GitImageDiffView } from './fileBrowser/GitImageDiffView';
import { FilePathActions } from './fileBrowser/FilePathActions';
import { isImageFile } from './fileBrowser/utils';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { fetchCommitDiff } from './effect/gitClient';
import { isHtmlFile, isMarkdownFile } from './toolCallUtils';
import { JsonPreviewModal } from './fileBrowser/JsonPreviewModal';
import { isImeKey, useJsonSearch, blurActiveElement, useAIBridge, ResizableSidebar } from '@cockpit/shared-ui';

// Types
export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  date: string;
  subject: string;
  body: string;
  relativeDate?: string;
  time?: number; // Unix timestamp (for blame)
}

interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  oldPath?: string;
  additions: number;
  deletions: number;
}

interface FileDiff {
  oldContent: string;
  newContent: string;
  filePath: string;
  isNew: boolean;
  isDeleted: boolean;
  /** Image paths carry no content — see fileBrowser/types.ts FileDiff. */
  isImage?: boolean;
  oldRev?: string | null;
  newRev?: string | null;
}

// Format date time for display (e.g., "01-15 14:30" or "2024-01-15 14:30")
function formatDateTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const isThisYear = date.getFullYear() === now.getFullYear();

  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');

  if (isThisYear) {
    return `${month}-${day} ${hours}:${minutes}`;
  }
  return `${date.getFullYear()}-${month}-${day} ${hours}:${minutes}`;
}

// Main component props
interface CommitDetailPanelProps {
  isOpen: boolean;
  onClose: () => void;
  commit: CommitInfo | null;
  cwd: string;
  embedded?: boolean; // Embedded mode, no Modal wrapper or title bar
  initialFilePath?: string; // Initially selected file path
  onContentSearch?: (query: string) => void; // Selected text → project-wide search
  onLocateInTree?: (filePath: string) => void;
}

export function CommitDetailPanel({ isOpen, onClose, commit, cwd, embedded = false, initialFilePath, onContentSearch, onLocateInTree }: CommitDetailPanelProps) {
  const { t } = useTranslation();
  const [files, setFiles] = useState<FileChange[]>([]);
  const [fileTree, setFileTree] = useState<GitFileNode<unknown>[]>([]);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [selectedFile, setSelectedFile] = useState<FileChange | null>(null);
  const [fileDiff, setFileDiff] = useState<FileDiff | null>(null);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);
  const [jsonPreview, setJsonPreview] = useState<{ content: string; filePath: string } | null>(null);
  // HTML preview overlay. Historical commit content → always UNTRUSTED (no bash
  // SDK): a registered-app path can't vouch for an arbitrary old revision. Note
  // the rendered page is served from CURRENT disk (HtmlAppFrame URL mode), so it
  // may differ from this commit's snapshot — see the module note.
  const [htmlPreview, setHtmlPreview] = useState<{ content: string; filePath: string } | null>(null);
  // Markdown preview overlay of the commit's "after" content (selection
  // comments + send to AI), same modal as the status pane's.
  const [mdPreview, setMdPreview] = useState<{ content: string; filePath: string } | null>(null);
  const closeMdPreview = useCallback(() => setMdPreview(null), []);
  const closeJsonPreview = useCallback(() => setJsonPreview(null), []);
  // 精简/全文 — pane-local, defaults to compact (same as StatusDiffPane).
  const [density, setDensity] = useState<'compact' | 'full'>('compact');
  // split/unified — pane-local, defaults to unified; not persisted (same policy
  // as density and the tool-call diff viewer).
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('unified');
  const commitPreRef = useRef<HTMLPreElement>(null);
  const commitJsonSearch = useJsonSearch(commitPreRef);

  // "Explain" is built here rather than handed down by the mount sites: this
  // panel owns `commit`, and both mounts (History tab, blame popup) would
  // otherwise have to reproduce the same message. Naming the sha keeps the
  // agent off the working-tree copy, and asking about the *change* rather
  // than the file is what makes deleted paths answerable at all.
  const aiBridge = useAIBridge();
  const commitShortHash = commit?.shortHash;
  const handleExplainFile = useCallback((path: string) => {
    if (!commitShortHash) return;
    aiBridge?.sendMessage(t('explain.commitFileMessage', { hash: commitShortHash, path }));
  }, [aiBridge, t, commitShortHash]);

  // ESC / Cmd+F
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'f' && jsonPreview) {
        e.preventDefault();
        commitJsonSearch.open();
        return;
      }
      if (e.key === 'Escape') {
        if (commitJsonSearch.isVisible) {
          commitJsonSearch.close();
          return;
        }
        if (htmlPreview) {
          setHtmlPreview(null);
          return;
        }
        // InteractiveMarkdownPreview closes itself on ESC too; this only keeps
        // the same keypress from also closing the whole panel.
        if (mdPreview) {
          setMdPreview(null);
          return;
        }
        if (jsonPreview) {
          setJsonPreview(null);
          return;
        }
        // Blur the trigger so it doesn't keep a stuck focus ring after ESC.
        blurActiveElement();
        onClose();
      }
    };
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [isOpen, onClose, htmlPreview, mdPreview, jsonPreview, commitJsonSearch]);

  // Load files when commit changes
  useEffect(() => {
    if (!isOpen || !commit) return;

    queueMicrotask(() => {
      setFiles([]);
      setFileTree([]);
      setSelectedFile(null);
      setFileDiff(null);
      setIsLoadingFiles(true);
    });

    BrowserRuntime.runPromiseExit(fetchCommitDiff(cwd, commit.hash)).then((exit) => {
      if (exit._tag === 'Success') {
        const fileList: FileChange[] = (exit.value.files ?? []) as FileChange[];
        setFiles(fileList);
        const tree = buildGitFileTree(fileList);
        setFileTree(tree);
        setExpandedPaths(new Set(collectGitTreeDirPaths(tree)));

        // If initialFilePath is set, auto-select the corresponding file
        if (initialFilePath && fileList.length > 0) {
          const matchedFile = fileList.find(f => f.path === initialFilePath);
          if (matchedFile) {
            setTimeout(() => {
              setSelectedFile(matchedFile);
              // Load diff
              BrowserRuntime.runPromiseExit(
                fetchCommitDiff(cwd, commit.hash, matchedFile.path)
              ).then((diffExit) => {
                if (diffExit._tag === 'Success') {
                  setFileDiff(diffExit.value as unknown as FileDiff);
                } else {
                  console.error(diffExit.cause);
                }
              });
            }, 0);
          }
        }
      } else {
        console.error(exit.cause);
      }
      setIsLoadingFiles(false);
    });
  }, [isOpen, commit, cwd, initialFilePath]);

  // Load diff when file selected
  const handleSelectFile = useCallback((file: FileChange) => {
    if (!commit) return;
    setSelectedFile(file);
    setIsLoadingDiff(true);
    BrowserRuntime.runPromiseExit(fetchCommitDiff(cwd, commit.hash, file.path)).then((exit) => {
      if (exit._tag === 'Success') {
        setFileDiff(exit.value as unknown as FileDiff);
      } else {
        console.error(exit.cause);
      }
      setIsLoadingDiff(false);
    });
  }, [cwd, commit]);

  // Toggle directory expand/collapse
  const handleToggle = useCallback((path: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  // Format display date
  const displayDate = useMemo(() => {
    if (!commit) return '';
    if (commit.date) {
      return formatDateTime(commit.date);
    }
    if (commit.time) {
      return new Date(commit.time * 1000).toLocaleString();
    }
    return '';
  }, [commit]);

  const fileDiffPath = fileDiff?.filePath;
  const filePathActions = useMemo(() => fileDiffPath ? (
    <FilePathActions cwd={cwd} filePath={fileDiffPath} onLocateInTree={onLocateInTree} />
  ) : null, [cwd, fileDiffPath, onLocateInTree]);

  if (!isOpen || !commit) return null;

  // Images get the preview treatment the status pane gives them instead of a
  // text diff — `git show` on a PNG is mojibake, not a document. The extension
  // check is a fallback for a server that predates the `isImage` flag.
  const isImageDiff = !!fileDiff && (fileDiff.isImage === true || isImageFile(fileDiff.filePath));

  // Content section (shared between embedded and modal modes)
  const content = (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Commit info header */}
      <div className="px-4 py-3 border-b border-border flex-shrink-0">
        <div className="text-sm font-medium text-foreground mb-2">
          {commit.subject}
        </div>
        {commit.body && (
          <div className="text-xs text-muted-foreground whitespace-pre-wrap mb-3 max-h-32 overflow-y-auto border-l-2 border-border pl-3">
            {commit.body}
          </div>
        )}
        <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-1">
            <span className="text-foreground-subtle">{t('commitDetail.hash')}</span>
            <span className="font-mono bg-accent px-1.5 py-0.5 rounded">
              {commit.hash}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-foreground-subtle">{t('commitDetail.author')}</span>
            <span>{commit.author}</span>
            <span className="text-foreground-subtle">&lt;{commit.authorEmail}&gt;</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-foreground-subtle">{t('commitDetail.date')}</span>
            <span>{displayDate}</span>
            {commit.relativeDate && (
              <span className="text-foreground-subtle">({commit.relativeDate})</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <span className="text-foreground-subtle">{t('commitDetail.files')}</span>
            <span>{t('commitDetail.nChanges', { count: files.length })}</span>
          </div>
          {/* Density / split toggles say nothing about an image — hidden for
              image files, same as the status pane's toolbar. */}
          {!isImageDiff && (
            <div className="ml-auto flex items-center gap-2">
              <DiffDensityToggle value={density} onChange={setDensity} />
              <DiffViewModeToggle value={viewMode} onChange={setViewMode} />
            </div>
          )}
        </div>
      </div>

      {/* File tree + Diff container */}
      <div className="flex-1 flex overflow-hidden">
        {/* File tree */}
        <ResizableSidebar>
          {isLoadingFiles ? (
            <div className="p-4 text-center text-muted-foreground text-sm">{t('commitDetail.loadingFiles')}</div>
          ) : (
            <>
            {files.length > 0 && <ChangeSummaryBar files={files} />}
            <GitFileTree
              files={fileTree}
              selectedPath={selectedFile?.path || null}
              expandedPaths={expandedPaths}
              onSelect={(node) => node.file && handleSelectFile(node.file as FileChange)}
              onToggle={handleToggle}
              cwd={cwd}
              showChanges={true}
              showChangeClass
              emptyMessage={t('commitDetail.noFileChanges')}
              className="py-1"
              onExplain={aiBridge && commitShortHash ? handleExplainFile : undefined}
              explainDisabled={aiBridge?.isLoading}
            />
            </>
          )}
        </ResizableSidebar>

        {/* Diff view */}
        <div className="flex-1 min-w-0 overflow-hidden">
          {isLoadingDiff ? (
            <div className="h-full flex items-center justify-center text-muted-foreground text-sm">{t('commitDetail.loadingDiff')}</div>
          ) : fileDiff ? (
            isImageDiff ? (
              <div className="h-full flex flex-col">
                <div className="flex-shrink-0 px-2 py-1 border-b border-border bg-accent">
                  {filePathActions}
                </div>
                <div className="flex-1 min-h-0">
                  <GitImageDiffView
                    cwd={cwd}
                    filePath={fileDiff.filePath}
                    // Fall back to the commit itself when the server didn't name
                    // the revisions: the image at least renders on its "after" side.
                    oldRev={fileDiff.oldRev ?? (fileDiff.isNew ? null : `${commit.hash}^1`)}
                    newRev={fileDiff.newRev ?? (fileDiff.isDeleted ? null : commit.hash)}
                  />
                </div>
              </div>
            ) : viewMode === 'unified' ? (
              <DiffUnifiedView
                oldContent={fileDiff.oldContent}
                newContent={fileDiff.newContent}
                filePath={fileDiff.filePath}
                cwd={cwd}
                enableComments={true}
                compact={density === 'compact'}
                headerLeading={filePathActions}
                onPreview={
                  fileDiff.isDeleted
                    ? undefined
                    : isHtmlFile(fileDiff.filePath)
                      ? () => setHtmlPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                      : isMarkdownFile(fileDiff.filePath)
                        ? () => setMdPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                      : fileDiff.filePath.endsWith('.json')
                        ? () => setJsonPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                        : undefined
                }
                previewLabel={fileDiff.filePath.endsWith('.json') ? t('common.readable') : t('common.preview')}
                onContentSearch={onContentSearch}
              />
            ) : (
              <DiffView
                oldContent={fileDiff.oldContent}
                newContent={fileDiff.newContent}
                filePath={fileDiff.filePath}
                isNew={fileDiff.isNew}
                isDeleted={fileDiff.isDeleted}
                cwd={cwd}
                enableComments={true}
                compact={density === 'compact'}
                headerLeading={filePathActions}
                onPreview={
                  fileDiff.isDeleted
                    ? undefined
                    : isHtmlFile(fileDiff.filePath)
                      ? () => setHtmlPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                      : isMarkdownFile(fileDiff.filePath)
                        ? () => setMdPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                      : fileDiff.filePath.endsWith('.json')
                        ? () => setJsonPreview({ content: fileDiff.newContent, filePath: fileDiff.filePath })
                        : undefined
                }
                previewLabel={fileDiff.filePath.endsWith('.json') ? t('common.readable') : t('common.preview')}
                onContentSearch={onContentSearch}
              />
            )
          ) : (
            <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
              {t('commitDetail.selectFileToView')}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const jsonPreviewModal = jsonPreview && (
    <JsonPreviewModal
      preview={jsonPreview}
      onClose={closeJsonPreview}
      search={commitJsonSearch}
      preRef={commitPreRef}
    />
  );

  // HTML preview modal — opening it is an explicit gesture → trusted. Own Portal overlay.
  const htmlPreviewModal = htmlPreview && (
    <HtmlPreviewModal
      filePath={htmlPreview.filePath}
      content={htmlPreview.content}
      cwd={cwd}
      onClose={() => setHtmlPreview(null)}
    />
  );

  const mdPreviewModal = mdPreview && (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-scrim" onClick={closeMdPreview}>
      <div
        className="bg-card rounded-lg shadow-lv3 w-full max-w-[90%] h-full flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <InteractiveMarkdownPreview
          content={mdPreview.content}
          filePath={mdPreview.filePath}
          cwd={cwd}
          onClose={closeMdPreview}
        />
      </div>
    </div>
  );

  // Embedded mode: no Modal wrapper or title bar, but has a close button in top-right
  if (embedded) {
    return (
      <div className="bg-card w-full h-full flex flex-col relative">
        <button
          onClick={onClose}
          className="absolute top-2 right-2 z-10 p-1 text-foreground-subtle hover:text-foreground hover:bg-hover rounded transition-colors"
          title={t('common.close')}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
        {content}
        {jsonPreviewModal}
        {htmlPreviewModal}
        {mdPreviewModal}
      </div>
    );
  }

  // Modal mode
  return (
    <div className="fixed inset-0 z-[60] bg-scrim" onClick={onClose}>
      <div
        className="bg-card w-full h-full flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h3 className="text-sm font-medium text-foreground">{t('commitDetail.title')}</h3>
          <button
            onClick={onClose}
            className="p-1 text-foreground-subtle hover:text-foreground hover:bg-hover rounded transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        {content}
        {jsonPreviewModal}
        {htmlPreviewModal}
        {mdPreviewModal}
      </div>
    </div>
  );
}
