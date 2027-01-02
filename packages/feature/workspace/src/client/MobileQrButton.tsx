'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, QrCode, Smartphone } from 'lucide-react';
import { Effect } from 'effect';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { isImeKey, copyTextToClipboard, toast, useLayoutMode, useTouchScreen } from '@cockpit/shared-ui';
import { loadMobileLinkToken, renderQrSvg } from './effect/workspaceClient';
import { buildMobileUrl, isLoopbackHostname } from './mobileLink';
import { useIpDirectStatus, useTailscaleStatus } from './useRemoteAccessStatus';

interface MobileQrButtonProps {
  cwd?: string;
  sessionId?: string;
}

type QrState =
  | { status: 'loading' }
  | { status: 'ready'; url: string; svg: string; hasToken: boolean }
  | { status: 'error' };

/**
 * Top-bar button that shows a QR code for the mobile route (/m), so a phone can
 * open the session being viewed. A desktop opened on loopback uses an active
 * network listener address. When token mode is on, the phone signs in on first scan.
 */
export function MobileQrButton({ cwd, sessionId }: MobileQrButtonProps) {
  const { t, i18n } = useTranslation();
  // Already on the phone (a narrow window or a touch screen showing the desktop
  // UI): a code to scan with a phone is pointless there; UseMobileButton is the
  // way to /m instead.
  const compact = useLayoutMode() === 'compact';
  const touch = useTouchScreen();
  const onPhone = compact || touch;
  const [location, setLocation] = useState<{ local: boolean; origin: string }>();
  const { status } = useIpDirectStatus(location?.local === true);
  const { status: tailscale } = useTailscaleStatus(location?.local === true);
  const localEndpoint = tailscale?.url && tailscale.activeToken ? tailscale : status;
  const localToken = localEndpoint?.activeToken;
  const origin = location?.local ? (localToken ? localEndpoint?.url : null) : location?.origin;
  const [open, setOpen] = useState(false);
  const [renderedQr, setQr] = useState<{ key: string; state: QrState }>();
  const qrKey = JSON.stringify([origin, cwd, sessionId, localToken]);
  const qr: QrState = renderedQr?.key === qrKey ? renderedQr.state : { status: 'loading' };
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocation({ local: isLoopbackHostname(window.location.hostname), origin: window.location.origin });
  }, []);

  useEffect(() => {
    if (!origin) setOpen(false);
  }, [origin]);

  // Rebuild the code on every open so it follows the active session.
  useEffect(() => {
    if (!open || !origin) return;
    let cancelled = false;
    setQr({ key: qrKey, state: { status: 'loading' } });
    const program = Effect.gen(function* () {
      const token = localToken ?? (yield* loadMobileLinkToken());
      const url = buildMobileUrl(origin, { cwd, sessionId, token });
      const svg = yield* renderQrSvg(url);
      return { url, svg, hasToken: token !== null };
    });
    BrowserRuntime.runPromiseExit(program).then((exit) => {
      if (cancelled) return;
      setQr({ key: qrKey, state: exit._tag === 'Success' ? { status: 'ready', ...exit.value } : { status: 'error' } });
    });
    return () => {
      cancelled = true;
    };
  }, [open, origin, cwd, sessionId, qrKey, localToken]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const toggle = useCallback(() => setOpen((v) => !v), []);
  const copyLink = useCallback(async (url: string) => {
    const exit = await BrowserRuntime.runPromiseExit(copyTextToClipboard(url));
    toast(t(exit._tag === 'Success' ? 'toast.linkCopied' : 'common.copyFailed'));
  }, [t]);

  if (!origin || onPhone) return null;

  return (
    <div className="relative" ref={containerRef}>
      <button
        onClick={toggle}
        className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover rounded-lg transition-colors"
        title={t('tabManagerTopBar.openOnPhone')}
      >
        <QrCode className="w-5 h-5" />
      </button>

      {open && (
        <div className="absolute top-full right-0 mt-1 w-60 p-3 bg-popover border border-border rounded-lg shadow-lv2 z-50">
          <div className="w-full aspect-square rounded-md bg-white p-2 flex items-center justify-center">
            {qr.status === 'ready' ? (
              <div
                className="w-full h-full [&>svg]:w-full [&>svg]:h-full"
                // Trusted markup: produced locally by the qrcode encoder.
                dangerouslySetInnerHTML={{ __html: qr.svg }}
              />
            ) : (
              <span className="text-xs text-neutral-500">
                {qr.status === 'error' ? t('tabManagerTopBar.phoneQrFailed') : t('common.loading')}
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-foreground text-center">
            {cwd && sessionId ? t('tabManagerTopBar.phoneQrSessionHint') : t('tabManagerTopBar.phoneQrHint')}
          </p>
          {qr.status === 'ready' && (
            <button
              type="button"
              onClick={() => void copyLink(qr.url)}
              className="mx-auto mt-2 flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-hover"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {t('tabManagerTopBar.phoneQrCopyLink')}
            </button>
          )}
          {qr.status === 'ready' && qr.hasToken && (
            <p className="mt-1 text-xs text-muted-foreground text-center">
              {t('tabManagerTopBar.phoneQrTokenWarning')}
            </p>
          )}
          {/* A link, not a second code: two side by side get mixed up, and the one above signs in. */}
          <div className="-mx-3 -mb-3 mt-3 border-t border-border p-1">
            <a
              href={`https://opencockpit.dev/${i18n.language.startsWith('zh') ? 'zh' : 'en'}/docs/get-started/phone-app/`}
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpen(false)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-caption text-brand hover:bg-hover"
            >
              <Smartphone aria-hidden className="h-4 w-4 flex-shrink-0" />
              <span className="min-w-0 flex-1">{t('tabManagerTopBar.getAndroidApp')}</span>
              <ExternalLink aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
