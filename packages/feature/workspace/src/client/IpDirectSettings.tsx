'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { RemoteAccessLink } from './RemoteAccessLink';
import { refreshIpDirectStatus, useIpDirectStatus } from './useRemoteAccessStatus';
import { setIpDirect } from './effect/workspaceClient';

export function IpDirectSettings({ buttonClass, primaryButtonClass }: { buttonClass: string; primaryButtonClass: string }) {
  const { t } = useTranslation();
  const { status, failed } = useIpDirectStatus();
  const [chosenAddress, setChosenAddress] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [changeFailed, setChangeFailed] = useState(false);

  const addresses = status?.addresses.filter(({ address }) => !address.includes(':')) ?? [];
  const configuredAddress = status?.address ?? '';
  const selectedAddress = chosenAddress ?? (configuredAddress.includes(':') ? '' : configuredAddress);
  const enabled = status?.enabled ?? false;
  const hasSelectedAddress = addresses.some(({ address }) => address === selectedAddress);
  const canChangeIp = status?.canConfigure && (!enabled || status.address !== selectedAddress);
  const error = changeFailed ? 'changeFailed' : failed ? 'loadFailed' : undefined;

  async function toggle(enabled: boolean) {
    setBusy(true);
    setChangeFailed(false);
    const exit = await BrowserRuntime.runPromiseExit(setIpDirect(enabled ? selectedAddress : null));
    if (exit._tag === 'Success') {
      setChosenAddress(undefined);
      refreshIpDirectStatus();
    } else {
      setChangeFailed(true);
    }
    setBusy(false);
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
        <RemoteAccessLink key={status.url} address={status.url} token={status.activeToken} disabled={busy}
          buttonClass={buttonClass} primaryButtonClass={primaryButtonClass} />
      )}
      {(!status && !error || busy) && <p role="status" className="text-xs text-muted-foreground">{t('common.loading')}</p>}
      {error && <p role="alert" className="text-xs text-foreground">{t(`settings.ipDirect.${error}`)}</p>}
    </section>
  );
}
