'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { setTailscaleServe } from './effect/workspaceClient';
import { RemoteAccessLink } from './RemoteAccessLink';
import { refreshTailscaleStatus, useTailscaleStatus } from './useRemoteAccessStatus';

export function TailscaleServeSettings({ buttonClass, primaryButtonClass }: { buttonClass: string; primaryButtonClass: string }) {
  const { t } = useTranslation();
  const { status, failed } = useTailscaleStatus();
  const [busy, setBusy] = useState(false);
  const [changeFailed, setChangeFailed] = useState(false);
  const state = status?.state;
  const disabled = busy || state === 'starting';

  async function toggle(enabled: boolean) {
    setBusy(true);
    setChangeFailed(false);
    const exit = await BrowserRuntime.runPromiseExit(setTailscaleServe(enabled));
    setChangeFailed(exit._tag === 'Failure');
    refreshTailscaleStatus();
    setBusy(false);
  }

  return (
    <section className="space-y-2.5 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h4 className="text-xs font-medium text-foreground">{t('settings.tailscaleServe.title')}</h4>
          {status && (
            <p role="status" className={state === 'active' ? 'text-xs text-brand-foreground' : 'text-xs text-muted-foreground'}>
              {t(state === 'active' ? 'settings.tailscaleServe.active'
                : disabled ? 'common.loading' : 'settings.ipDirect.off')}
            </p>
          )}
        </div>
        {status && (
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            {!status.url && (
              <button type="button" className={primaryButtonClass} disabled={disabled || state === 'token'} onClick={() => toggle(true)}>
                {t('settings.tailscaleServe.enable')}
              </button>
            )}
            {status.enabled && (
              <button type="button" className={buttonClass} disabled={disabled} onClick={() => toggle(false)}>
                {t('settings.tailscaleServe.disable')}
              </button>
            )}
          </div>
        )}
      </div>
      {state && state !== 'off' && state !== 'active' && state !== 'starting' && (
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">
          {t(state === 'token' ? 'settings.tailscaleServe.token' : `settings.tailscaleServe.${state}`)}
          {state === 'notInstalled' && (
            <> <a className="text-brand-foreground underline" href="https://tailscale.com/download" target="_blank" rel="noreferrer">{t('settings.tailscaleServe.install')}</a></>
          )}
        </p>
      )}
      {status?.url && (
        <RemoteAccessLink key={status.url} address={status.url} token={status.activeToken} disabled={disabled}
          buttonClass={buttonClass} primaryButtonClass={primaryButtonClass} />
      )}
      {!status && !failed && <p role="status" className="text-xs text-muted-foreground">{t('common.loading')}</p>}
      {(failed || changeFailed) && <p role="alert" className="text-xs text-foreground">{t('settings.tailscaleServe.changeFailed')}</p>}
    </section>
  );
}
