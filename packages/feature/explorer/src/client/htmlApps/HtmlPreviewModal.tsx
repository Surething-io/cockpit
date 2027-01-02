'use client';

import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FrameEdgeSwipeStrip, Portal, toast, useOverlayDismiss } from '@cockpit/shared-ui';
import { ExternalLink, BookmarkPlus, SquareTerminal } from 'lucide-react';
import { toExternalBrowserAppUrl, toLocalAppUrl } from '@cockpit/shared-utils';
import { HtmlAppFrame } from '../HtmlAppFrame';
import { useAddHtmlApp } from './useAddHtmlApp';
import { HtmlAppSource } from './HtmlAppSource';

/**
 * Full-screen HTML preview modal. Mirrors MdPreviewModal's chrome; only the
 * rendered content differs. Shared across hosts (chat tool cards, the "view all
 * file changes" diff viewer, git-status / history change panes) so every entry
 * point renders the same preview / source / copy-path / add-app / open-in-console
 * affordances.
 *
 * SECURITY: opening this modal is an explicit user gesture, so the preview is
 * trusted (bash SDK enabled) — see the security note in HtmlAppFrame.
 */
export function HtmlPreviewModal({ filePath, content, hash = '', cwd, onClose, onContentSearch }: {
  filePath: string; content: string; cwd?: string;
  /** Anchor to open the page at, with its `#`. */
  hash?: string;
  onClose: () => void;
  onContentSearch?: (query: string) => void;
}) {
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const { t } = useTranslation();
  const addHtmlApp = useAddHtmlApp();
  // Preview (rendered iframe) vs. Source (read-only highlighted file). Default preview.
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  return (
    <Portal>
    <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-0 md:p-4" onClick={onClose}>
      <div className="bg-card shadow-lv3 w-full h-full rounded-none md:max-w-[90%] md:h-[90dvh] md:rounded-lg flex flex-col relative overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border flex-shrink-0">
          {/* Full absolute path. `direction: rtl` keeps the tail (file name)
              visible when the path is too long — bdi pins the LTR text run
              without inserting a character into copied paths. Hover shows
              the full path; click copies it. */}
          <span
            className="text-sm text-muted-foreground truncate min-w-0 flex-1 cursor-pointer hover:text-foreground transition-colors"
            style={{ direction: 'rtl', textAlign: 'left' }}
            data-tooltip={filePath}
            onClick={() => {
              navigator.clipboard.writeText(filePath);
              toast(t('common.copiedPath'));
            }}
          >
            <bdi dir="ltr">{filePath}</bdi>
          </span>
          {/* Preview / source toggle — mirrors Explorer's single-button pattern
              (previewing → "Exit preview"; source → "Preview"). Default preview. */}
          <button
            onClick={() => setMode(m => (m === 'preview' ? 'source' : 'preview'))}
            className={`px-1.5 py-0.5 text-xs rounded transition-colors flex-shrink-0 ${
              mode === 'preview' ? 'bg-brand text-white' : 'text-muted-foreground hover:bg-hover'
            }`}
          >
            {mode === 'preview' ? t('fileBrowser.exitPreview') : t('common.preview')}
          </button>
          {/* Add this HTML to the global HTML-apps registry (html.json). filePath
              is absolute here (from the tool call). Stays open so the user can
              keep viewing; a toast confirms added / already-added. */}
          <button
            onClick={() => addHtmlApp(filePath)}
            title={t('htmlApps.addTooltip')}
            className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors flex-shrink-0"
          >
            <BookmarkPlus className="w-4 h-4" />
          </button>
          {/* Open this same HTML in a Console browser bubble (panel 3). A window
              CustomEvent lets ConsoleView create the bubble + TabManager swipe to
              console without threading a prop chain through the panels. Closing
              the modal is required: it's a fixed z-50 overlay that would otherwise
              cover the console we just switched to. */}
          <button
            onClick={() => {
              window.dispatchEvent(new CustomEvent('console-open-browser', { detail: { url: filePath } }));
              onClose();
            }}
            title={t('common.openInConsole')}
            className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors flex-shrink-0"
          >
            <SquareTerminal className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              const appUrl = toLocalAppUrl(filePath, cwd) + hash;
              window.open(toExternalBrowserAppUrl(appUrl, window.location.origin), '_blank');
            }}
            title={t('browser.openInNewWindow')}
            className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors flex-shrink-0"
          >
            <ExternalLink className="w-4 h-4" />
          </button>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors flex-shrink-0">✕</button>
        </div>
        <div className="relative flex-1 overflow-hidden">
          {mode === 'preview' ? (
            <>
            <HtmlAppFrame
              content={content}
              filePath={filePath}
              hash={hash}
              cwd={cwd}
              // Search jumps to the explorer panel — close the modal so the
              // results aren't hidden underneath it.
              onContentSearch={onContentSearch ? (query) => { onContentSearch(query); onClose(); } : undefined}
            />
            <FrameEdgeSwipeStrip />
            </>
          ) : (
            // Source view: entry file + its sibling deps (sidebar); text via
            // CodeViewer, images previewed. Raw files (pre-injection).
            <HtmlAppSource entryPath={filePath} entryContent={content} cwd={cwd} />
          )}
        </div>
      </div>
    </div>
    </Portal>
  );
}

export default HtmlPreviewModal;
