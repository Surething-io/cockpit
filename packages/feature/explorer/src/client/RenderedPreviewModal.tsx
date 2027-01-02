'use client';

import { useState, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Portal, toast, useOverlayDismiss } from '@cockpit/shared-ui';
import { CodeViewer } from './CodeViewer';

export interface FilePreviewModalProps {
  filePath: string;
  content: string;
  onClose: () => void;
  /** Raise above z-50 when opened from inside another overlay (Portal renders to <body>). */
  zClassName?: string;
}

/**
 * Full-screen preview of a text file that has a rendered view. Mirrors HtmlPreviewModal's chrome (path +
 * copy-on-click, one toggle button, close) so an artifact off an AI
 * reply opens the same way a `.md` or `.html` one does.
 *
 * Two views, rendered by default: the one passed in, and the raw source
 * through CodeViewer (line numbers + search) for when the parse is the thing
 * being checked.
 *
 * Content is a prop, not fetched here — same reason as MdPreviewModal: hosts
 * already differ in how they read the file.
 */
export function RenderedPreviewModal({ filePath, content, onClose, zClassName = 'z-50', viewLabel, children }: FilePreviewModalProps & {
  viewLabel: string;
  /** The rendered view. */
  children: ReactNode;
}) {
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const { t } = useTranslation();
  const [mode, setMode] = useState<'view' | 'raw'>('view');

  return (
    <Portal>
      <div
        ref={overlayRef}
        className={`fixed inset-0 ${zClassName} flex items-center justify-center bg-scrim p-0 md:p-4`}
        onClick={onClose}
      >
        <div
          className="bg-card shadow-lv3 w-full h-full rounded-none md:max-w-[90%] md:h-[90dvh] md:rounded-lg flex flex-col relative overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border flex-shrink-0">
            {/* Full absolute path, tail-visible when long (see HtmlPreviewModal). Click copies. */}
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
            <div className="flex items-center gap-1 bg-accent rounded p-0.5 flex-shrink-0">
              {(['view', 'raw'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className={`px-2 py-0.5 text-xs rounded transition-colors ${
                    mode === m ? 'bg-card text-foreground shadow-lv1' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {m === 'view' ? viewLabel : t('csv.raw')}
                </button>
              ))}
            </div>
            <button
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors flex-shrink-0"
            >
              ✕
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-hidden">
            {mode === 'view' ? children : (
              <CodeViewer
                content={content}
                filePath={filePath}
                showLineNumbers={true}
                showSearch={true}
                className="h-full"
              />
            )}
          </div>
        </div>
      </div>
    </Portal>
  );
}
