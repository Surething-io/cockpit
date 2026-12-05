'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { copyTextToClipboard, toast } from '@cockpit/shared-ui';
import { buildMobileUrl } from './mobileLink';
import { renderQrSvg } from './effect/workspaceClient';

type QrCode = { url: string; svg?: string; failed?: boolean };

export function RemoteAccessLink({ address, token, disabled, buttonClass, primaryButtonClass }: {
  address: string;
  token: string | null;
  disabled: boolean;
  buttonClass: string;
  primaryButtonClass: string;
}) {
  const { t } = useTranslation();
  const [qr, setQr] = useState<QrCode | null>(null);
  const url = token ? buildMobileUrl(address, { token }) : null;
  const visibleQr = qr?.url === url ? qr : null;

  async function copyLink(link: string) {
    const exit = await BrowserRuntime.runPromiseExit(copyTextToClipboard(link));
    toast(t(exit._tag === 'Success' ? 'settings.ipDirect.linkCopied' : 'settings.ipDirect.copyFailed'));
  }

  async function toggleQr(link: string) {
    if (visibleQr) {
      setQr(null);
      return;
    }
    setQr({ url: link });
    const exit = await BrowserRuntime.runPromiseExit(renderQrSvg(link));
    setQr((current) => current?.url !== link ? current : exit._tag === 'Success'
      ? { url: link, svg: exit.value }
      : { url: link, failed: true });
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-muted/50 px-2.5 py-2">
        <code className="min-w-0 text-xs text-foreground [overflow-wrap:anywhere]">{address}</code>
        {url && (
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <button type="button" className={primaryButtonClass} disabled={disabled} onClick={() => copyLink(url)}>
              {t('settings.ipDirect.copyLink')}
            </button>
            <button type="button" className={buttonClass} disabled={disabled} aria-expanded={!!visibleQr} onClick={() => toggleQr(url)}>
              {t(visibleQr ? 'settings.ipDirect.hideQr' : 'settings.ipDirect.showQr')}
            </button>
          </div>
        )}
      </div>
      {visibleQr && (
        <div className="flex h-44 w-44 max-w-full items-center justify-center rounded-md bg-white p-2">
          {visibleQr.svg ? (
            <div role="img" aria-label={t('settings.ipDirect.showQr')} className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: visibleQr.svg }} />
          ) : <span className="text-xs text-neutral-600">{t(visibleQr.failed ? 'tabManagerTopBar.phoneQrFailed' : 'common.loading')}</span>}
        </div>
      )}
      {url && <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.ipDirect.tokenWarning')}</p>}
    </>
  );
}
