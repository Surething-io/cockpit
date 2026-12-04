'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { copyTextToClipboard, toast } from '@cockpit/shared-ui';
import { buildMobileUrl } from './mobileLink';
import { refreshIpDirectStatus, useIpDirectStatus } from './useIpDirectStatus';
import {
  renderQrSvg, setIpDirect,
} from './effect/workspaceClient';

type QrCode = { url: string; svg?: string; failed?: boolean };
export function IpDirectSettings({ buttonClass, primaryButtonClass }: { buttonClass: string; primaryButtonClass: string }) {
  const { t } = useTranslation();
  const { status, failed } = useIpDirectStatus();
  const [chosenAddress, setChosenAddress] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [changeFailed, setChangeFailed] = useState(false);
  const [qr, setQr] = useState<QrCode | null>(null);

  const addresses = status?.addresses.filter(({ address }) => !address.includes(':')) ?? [];
  const configuredAddress = status?.address ?? '';
  const selectedAddress = chosenAddress ?? (configuredAddress.includes(':') ? '' : configuredAddress);
  const enabled = status?.enabled ?? false;
  const hasSelectedAddress = addresses.some(({ address }) => address === selectedAddress);
  const canChangeIp = status?.canConfigure && (!enabled || status.address !== selectedAddress);
  const error = changeFailed ? 'changeFailed' : failed ? 'loadFailed' : undefined;
  const token = status?.activeToken;
  const url = status?.url && token ? buildMobileUrl(status.url, { token }) : null;
  const visibleQr = qr?.url === url ? qr : null;

  async function toggle(enabled: boolean) {
    setBusy(true);
    setChangeFailed(false);
    const exit = await BrowserRuntime.runPromiseExit(setIpDirect(enabled ? selectedAddress : null));
    if (exit._tag === 'Success') {
      setChosenAddress(undefined);
      refreshIpDirectStatus();
      setQr(null);
    } else {
      setChangeFailed(true);
    }
    setBusy(false);
  }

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
    <section className="space-y-2.5 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h4 className="text-xs font-medium text-foreground">{t('settings.ipDirect.title')}</h4>
          {status?.state === 'available' && (
            <p role="status" className={`text-xs ${status.url ? 'text-brand-foreground' : 'text-muted-foreground'}`}>
              {t(status.url ? 'settings.ipDirect.active' : 'settings.ipDirect.off')}
            </p>
          )}
        </div>
        {status && (
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <label className="flex min-w-0 max-w-full items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">{t('settings.ipDirect.address')}</span>
              <select value={selectedAddress} onChange={(event) => setChosenAddress(event.target.value)} disabled={busy}
                className="min-h-8 min-w-0 max-w-60 truncate rounded-md border border-border bg-card px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="">{t('settings.ipDirect.select')}</option>
                {selectedAddress && !hasSelectedAddress && <option value={selectedAddress} disabled>{selectedAddress}</option>}
                {addresses.map(({ name, address }) => (
                  <option key={`${name}:${address}`} value={address}>{address} · {name}</option>
                ))}
              </select>
            </label>
            {canChangeIp && (
              <button type="button" className={enabled ? buttonClass : primaryButtonClass} disabled={busy || !hasSelectedAddress} onClick={() => toggle(true)}>
                {t(enabled ? 'settings.ipDirect.change' : 'settings.ipDirect.enable')}
              </button>
            )}
            {status.canDisable && (
              <button type="button" className={buttonClass} disabled={busy} onClick={() => toggle(false)}>
                {t('settings.ipDirect.disable')}
              </button>
            )}
          </div>
        )}
      </div>
      {status && status.state !== 'available' && (
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">{t(`settings.ipDirect.${status.state}`)}</p>
      )}
      {status?.url && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-muted/50 px-2.5 py-2">
          <code className="min-w-0 text-xs text-foreground [overflow-wrap:anywhere]">{status.url}</code>
          {url && (
            <div className="flex max-w-full flex-wrap items-center gap-1.5">
              <button type="button" className={primaryButtonClass} disabled={busy} onClick={() => copyLink(url)}>
                {t('settings.ipDirect.copyLink')}
              </button>
              <button type="button" className={buttonClass} disabled={busy} aria-expanded={!!visibleQr} onClick={() => toggleQr(url)}>
                {t(visibleQr ? 'settings.ipDirect.hideQr' : 'settings.ipDirect.showQr')}
              </button>
            </div>
          )}
        </div>
      )}
      {visibleQr && (
        <div className="flex h-44 w-44 max-w-full items-center justify-center rounded-md bg-white p-2">
          {visibleQr.svg ? (
            <div role="img" aria-label={t('settings.ipDirect.showQr')} className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: visibleQr.svg }} />
          ) : <span className="text-xs text-neutral-600">{t(visibleQr.failed ? 'tabManagerTopBar.phoneQrFailed' : 'common.loading')}</span>}
        </div>
      )}
      {url && <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.ipDirect.tokenWarning')}</p>}
      {(!status && !error || busy) && <p role="status" className="text-xs text-muted-foreground">{t('common.loading')}</p>}
      {error && <p role="alert" className="text-xs text-foreground">{t(`settings.ipDirect.${error}`)}</p>}
    </section>
  );
}
