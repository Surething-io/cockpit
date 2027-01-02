'use client';

import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';

// Back must work even while the Console bundle is still crossing the phone link.
const ConsoleView = lazy(() => import('@cockpit/feature-console').then((m) => ({ default: m.ConsoleView })));

export function MobileConsoleSheet({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  useEdgeSwipeBack(rootRef, onClose);
  useHistoryBackClose(onClose);

  // Where a soft keyboard shrinks the window, the sheet follows its parent (100dvh) by itself.
  // Where it only shrinks and pans the visual viewport, keep the input and the terminal's touch
  // keys above it. Never hold the sheet to a height the window no longer has: an Android WebView
  // that is late to update the visual viewport would leave the input under the keyboard.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const sheet = rootRef.current;
    if (!viewport || !sheet) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      const overlaid = viewport.height < window.innerHeight - 1;
      sheet.style.top = overlaid ? `${viewport.offsetTop}px` : '';
      sheet.style.height = overlaid ? `${viewport.height}px` : '';
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    window.addEventListener('resize', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('console.title')}
      className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border py-1 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-medium">{t('console.title')}</h2>
          <div className="truncate text-xs text-muted-foreground">{cwd}</div>
        </div>
        <button type="button" onClick={onClose} aria-label={t('common.close')}
          className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground active:bg-active">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <Suspense fallback={<div className="p-4 text-center text-sm text-muted-foreground">{t('common.loading')}</div>}>
          <ConsoleView cwd={cwd} tabId="default" mobile />
        </Suspense>
      </div>
    </div>
  );
}
