'use client';

import { useState, useEffect, useRef, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeKey, Portal, useOverlayDismiss } from '@cockpit/shared-ui';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { fetchFileByPath } from './effect/filesClient';
import { DiffView, DiffUnifiedView } from './index';
import { CodeViewer } from './index';
import { MarkdownRenderer } from '@cockpit/shared-ui';
import { TocSidebar } from '@cockpit/shared-ui';
import { rehypeSourceLines } from '@cockpit/shared-ui';
import { toast } from '@cockpit/shared-ui';
import { resolveBashCwd } from '@cockpit/shared-utils';
import { useJsonSearch, JsonSearchBar } from '@cockpit/shared-ui';
import { ResizableSidebar } from '@cockpit/shared-ui';
import { FileImagePreview } from './index';
import {
  isValidJson,
  formatAsJson,
  formatAsHumanReadable,
  isEditInput,
  getFilePath,
  isImageFile,
  isMarkdownFile,
} from './index';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// ============================================
// FilePreview - File preview component
// ============================================

interface FilePreviewProps {
  filePath: string;
}

function FilePreview({ filePath }: FilePreviewProps) {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchingRef = useRef(false);

  const isMd = isMarkdownFile(filePath);
  const isImage = isImageFile(filePath);

  useEffect(() => {
    // Image files do not need text content loading
    if (isImage) {
      setIsLoading(false);
      return;
    }
    if (fetchingRef.current) return;
    fetchingRef.current = true;

    const loadFile = async () => {
      setIsLoading(true);
      setError(null);
      const exit = await BrowserRuntime.runPromiseExit(fetchFileByPath(filePath));
      if (exit._tag === 'Success') {
        setFileContent(exit.value.content ?? null);
      } else {
        const failure = exit.cause._tag === 'Fail' ? exit.cause.error : null;
        const inner = failure?.cause;
        setError(inner instanceof Error ? inner.message : 'Failed to load file');
      }
      setIsLoading(false);
      fetchingRef.current = false;
    };
    loadFile();
  }, [filePath, isImage]);

  if (error) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-xs text-red-11">{error}</div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <span className="text-sm text-muted-foreground">Loading...</span>
      </div>
    );
  }

  // Image file: shared component, same cache/etag semantics as the file browser.
  if (isImageFile(filePath)) {
    return (
      <FileImagePreview
        absPath={filePath}
        className="flex items-center justify-center h-full overflow-auto"
        imgClassName="max-w-full max-h-full object-contain"
        alt={pathBaseName(filePath) || 'image'}
      />
    );
  }

  if (!fileContent) {
    return (
      <div className="flex items-center justify-center h-full">
        <span className="text-sm text-muted-foreground">No content</span>
      </div>
    );
  }

  if (isMd) {
    return <FilePreviewMarkdown content={fileContent} filePath={filePath} />;
  }

  return (
    <CodeViewer
      content={fileContent}
      filePath={filePath}
      showLineNumbers={true}
      showSearch={true}
      className="h-full"
    />
  );
}

// ============================================
// FilePreviewMarkdown - Markdown preview (with TOC sidebar)
// ============================================

const REHYPE_PLUGINS = [rehypeSourceLines];

function FilePreviewMarkdown({ content, filePath }: { content: string; filePath: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Document-relative images resolve against the previewed file's directory.
  const basePath = useMemo(() => resolveBashCwd(filePath), [filePath]);
  return (
    <div className="h-full flex">
      <TocSidebar content={content} containerRef={containerRef} />
      <div ref={containerRef} className="flex-1 overflow-auto p-4">
        <MarkdownRenderer content={content} basePath={basePath} rehypePlugins={REHYPE_PLUGINS} />
      </div>
    </div>
  );
}

// ============================================
// PreviewModal - Preview modal window component
// ============================================

export type ViewMode = 'readable' | 'json' | 'diff-unified' | 'diff-split' | 'file';

interface PreviewModalProps {
  title: string;
  content: string;
  toolName?: string;
  /**
   * Tool-call result. When given, `content` is treated as the call's input
   * and the two are stacked (input on top, result below), each half
   * scrolling on its own. The view-mode switch applies to the input.
   */
  result?: string;
  /** Left column next to the content (e.g. a list of sibling tool calls). */
  sidebar?: ReactNode;
  onClose: () => void;
}

export function PreviewModal({ title, content, toolName, result, sidebar, onClose }: PreviewModalProps) {
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const { t } = useTranslation();
  const isJson = isValidJson(content);
  const editInput = isEditInput(content);
  const filePath = getFilePath(content);
  const hasDiffMode = !!editInput;
  const hasFileMode = !!filePath;

  const getDefaultMode = (): ViewMode => {
    if ((toolName === 'Read' || toolName === 'Write') && hasFileMode) return 'file';
    if (hasDiffMode) return 'diff-unified';
    if (isJson) return 'readable';
    return 'json';
  };

  const [viewMode, setViewMode] = useState<ViewMode>(getDefaultMode());
  // A host can swap what is previewed without remounting (the sidebar picks
  // another tool call): re-derive the default view for the new content,
  // using React's adjust-state-during-render pattern.
  const contentKey = `${toolName ?? ''}\0${content}`;
  const [shownKey, setShownKey] = useState(contentKey);
  if (shownKey !== contentKey) {
    setShownKey(contentKey);
    setViewMode(getDefaultMode());
  }
  const previewPreRef = useRef<HTMLPreElement>(null);
  const jsonSearch = useJsonSearch(previewPreRef);

  // ESC / Cmd+F keyboard handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'f' && viewMode === 'readable' && isJson) {
        e.preventDefault();
        jsonSearch.open();
        return;
      }
      if (e.key === 'Escape') {
        if (jsonSearch.isVisible) {
          jsonSearch.close();
          return;
        }
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, viewMode, isJson, jsonSearch]);

  const renderContent = () => {
    if (viewMode === 'file' && filePath) {
      return <FilePreview filePath={filePath} />;
    }
    if (viewMode === 'diff-unified' && editInput) {
      return <DiffUnifiedView oldContent={editInput.old_string} newContent={editInput.new_string} filePath={editInput.file_path} />;
    }
    if (viewMode === 'diff-split' && editInput) {
      return <DiffView oldContent={editInput.old_string} newContent={editInput.new_string} filePath={editInput.file_path} />;
    }
    if (viewMode === 'readable' && isJson) {
      return (
        <>
          <JsonSearchBar search={jsonSearch} />
          <pre ref={previewPreRef} className="text-foreground whitespace-pre-wrap break-words" style={{ fontSize: '0.8125rem' }}>
            {formatAsHumanReadable(content)}
          </pre>
        </>
      );
    }
    return (
      <pre className="text-foreground whitespace-pre-wrap break-words" style={{ fontSize: '0.8125rem' }}>
        {isJson ? formatAsJson(content) : content}
      </pre>
    );
  };

  const formattedResult = useMemo(
    () => (result === undefined ? null : isValidJson(result) ? formatAsJson(result) : result),
    [result],
  );

  const modalWidth = viewMode === 'diff-split' ? 'max-w-[90%]' : 'max-w-[90%]';

  const modalContent = (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-0 md:p-4"
      onClick={onClose}
    >
      <div
        className={`bg-card shadow-lv3 w-full ${modalWidth} h-full md:h-[90dvh] rounded-none md:rounded-lg flex flex-col transition-all`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <h3 className="text-sm font-medium text-foreground truncate" title={title}>{title}</h3>
            {filePath && (
              <button
                onClick={() => {
                  navigator.clipboard.writeText(filePath);
                  toast(t('common.copiedPath'));
                }}
                className="p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-hover transition-colors"
                title={t('common.copyAbsPath')}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 flex-shrink-0 whitespace-nowrap">
            {/* View mode toggle */}
            {isJson && (
              <div className="flex items-center gap-1 bg-accent rounded p-0.5">
                {hasDiffMode && (
                  <>
                    <button
                      onClick={() => setViewMode('diff-split')}
                      className={`px-2 py-1 text-xs rounded transition-colors ${
                        viewMode === 'diff-split'
                          ? 'bg-card text-foreground shadow-lv1'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                      title={t('diffViewer.sideBySide')}
                    >
                      Split
                    </button>
                    <button
                      onClick={() => setViewMode('diff-unified')}
                      className={`px-2 py-1 text-xs rounded transition-colors ${
                        viewMode === 'diff-unified'
                          ? 'bg-card text-foreground shadow-lv1'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                      title={t('diffViewer.unified')}
                    >
                      Unified
                    </button>
                  </>
                )}
                {hasFileMode && (
                  <button
                    onClick={() => setViewMode('file')}
                    className={`px-2 py-1 text-xs rounded transition-colors ${
                      viewMode === 'file'
                        ? 'bg-card text-foreground shadow-lv1'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                    title={t('diffViewer.previewFile')}
                  >
                    File
                  </button>
                )}
                <button
                  onClick={() => setViewMode('readable')}
                  className={`px-2 py-1 text-xs rounded transition-colors ${
                    viewMode === 'readable'
                      ? 'bg-card text-foreground shadow-lv1'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t('common.readable')}
                </button>
                <button
                  onClick={() => setViewMode('json')}
                  className={`px-2 py-1 text-xs rounded transition-colors ${
                    viewMode === 'json'
                      ? 'bg-card text-foreground shadow-lv1'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  JSON
                </button>
              </div>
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
        <div className="flex-1 min-h-0 flex">
          {sidebar && (
            // Drag the divider to widen the list by up to 50% of its width.
            <ResizableSidebar>{sidebar}</ResizableSidebar>
          )}
          <div className="flex-1 min-w-0 flex flex-col">
            {/* Content */}
            {formattedResult === null ? (
              <div className="flex-1 min-h-0 overflow-auto p-4">
                {renderContent()}
              </div>
            ) : (
              // Input and result each scroll on their own rather than forming one
              // long page.
              <div className="flex-1 min-h-0 flex flex-col">
                {/* Diff / file views need a bounded box to fill; plain text input
                    (e.g. a Bash command) shrinks to its content, capped so the
                    result always keeps most of the room. */}
                <div className={`min-h-0 flex flex-col ${viewMode === 'diff-unified' || viewMode === 'diff-split' || viewMode === 'file' ? 'flex-1' : 'flex-shrink-0 max-h-[40%]'}`}>
                  <div className="px-4 pt-3 pb-1 text-xs text-muted-foreground">{t('toolCall.input')}</div>
                  <div className="flex-1 min-h-0 overflow-auto px-4 pb-3">
                    {renderContent()}
                  </div>
                </div>
                <div className="flex-1 min-h-0 flex flex-col border-t border-border">
                  <div className="px-4 pt-3 pb-1 text-xs text-muted-foreground">{t('toolCall.result')}</div>
                  <div className="flex-1 min-h-0 overflow-auto px-4 pb-3">
                    <pre className="text-foreground whitespace-pre-wrap break-words" style={{ fontSize: '0.8125rem' }}>
                      {formattedResult}
                    </pre>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return <Portal>{modalContent}</Portal>;
}
