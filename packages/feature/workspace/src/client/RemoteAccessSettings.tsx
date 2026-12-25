'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { copyTextToClipboard, toast } from '@cockpit/shared-ui';
import { IpDirectSettings } from './IpDirectSettings';
import { TailscaleServeSettings } from './TailscaleServeSettings';
import { OpenedPortsSettings } from './OpenedPortsSettings';
import { ConnectedDevices } from './ConnectedDevices';
import {
  generateRemoteAccessToken,
  loadRemoteAccess,
  restartServer,
  type RemoteAccessSettings as AccessSettings,
} from './effect/workspaceClient';

const buttonBase = 'inline-flex min-h-8 items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';
const buttonClass = `${buttonBase} border-border text-foreground hover:bg-hover`;
const primaryButtonClass = `${buttonBase} border-brand/30 bg-brand/10 text-brand-foreground hover:bg-brand/20`;

export function RemoteAccessSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AccessSettings | null>();
  const [busy, setBusy] = useState<'generating' | 'restarting' | null>(null);
  const [error, setError] = useState<'loadFailed' | 'generateFailed' | 'restartFailed' | null>(null);

  useEffect(() => {
    let cancelled = false;
    void BrowserRuntime.runPromiseExit(loadRemoteAccess()).then((exit) => {
      if (cancelled) return;
      if (exit._tag === 'Success') setSettings(exit.value);
      else setError('loadFailed');
    });
    return () => { cancelled = true; };
  }, []);

  async function generate() {
    setBusy('generating');
    setError(null);
    const exit = await BrowserRuntime.runPromiseExit(generateRemoteAccessToken());
    if (exit._tag === 'Success') setSettings(exit.value);
    else setError('generateFailed');
    setBusy(null);
  }

  async function copy(token: string) {
    const exit = await BrowserRuntime.runPromiseExit(copyTextToClipboard(token));
    toast(t(exit._tag === 'Success' ? 'settings.remoteAccess.copied' : 'settings.remoteAccess.copyFailed'));
  }

  async function restart() {
    setBusy('restarting');
    setError(null);
    const exit = await BrowserRuntime.runPromiseExit(restartServer());
    if (exit._tag === 'Success') window.location.reload();
    else {
      setError('restartFailed');
      setBusy(null);
    }
  }

  const token = settings?.token;

  return (
    <section className="space-y-2.5 border-t border-border pt-4">
      <h3 className="text-sm font-medium text-foreground">{t('settings.remoteAccess.title')}</h3>
      {settings === null && <p className="text-xs text-muted-foreground">{t('settings.remoteAccess.localOnly')}</p>}
      {settings === undefined && !error && <p role="status" className="text-xs text-muted-foreground">{t('common.loading')}</p>}
      {settings && (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.remoteAccess.description')}</p>
          <div className="divide-y divide-border rounded-lg border border-border">
            <section className="space-y-2 px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <h4 className="text-xs font-medium text-foreground">{t('settings.remoteAccess.token')}</h4>
                  <p role="status" className={`text-xs ${settings.token && !settings.pending ? 'text-brand-foreground' : 'text-muted-foreground'}`}>
                    {t(settings.external ? 'settings.remoteAccess.external'
                      : settings.pending ? 'settings.remoteAccess.pendingStatus'
                      : settings.token ? 'settings.remoteAccess.active' : 'settings.remoteAccess.off')}
                  </p>
                </div>
                <div className="flex max-w-full flex-wrap items-center gap-1.5">
                  {token && (
                    <button type="button" className={buttonClass} onClick={() => copy(token)}>
                      {t('settings.remoteAccess.copy')}
                    </button>
                  )}
                  {!settings.external && !settings.pending && (
                    <button type="button" className={settings.token ? buttonClass : primaryButtonClass} onClick={generate} disabled={busy !== null}>
                      {t(settings.token ? 'settings.remoteAccess.rotate' : 'settings.remoteAccess.generate')}
                    </button>
                  )}
                  {settings.canRestart && (
                    <button type="button" className={settings.pending ? primaryButtonClass : buttonClass} onClick={restart} disabled={busy !== null}>
                      {t(busy === 'restarting' ? 'settings.remoteAccess.restarting' : 'settings.remoteAccess.restart')}
                    </button>
                  )}
                </div>
              </div>
              {settings.pending && (
                <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.remoteAccess.pending')}</p>
              )}
              {!settings.canRestart && (
                <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.remoteAccess.manualRestart')}</p>
              )}
            </section>
            <IpDirectSettings buttonClass={buttonClass} primaryButtonClass={primaryButtonClass} />
            <TailscaleServeSettings buttonClass={buttonClass} primaryButtonClass={primaryButtonClass} />
            <ConnectedDevices />
          </div>
        </>
      )}
      <OpenedPortsSettings buttonClass={buttonClass} />
      {error && <p role="alert" className="text-xs text-foreground">{t(`settings.remoteAccess.${error}`)}</p>}
    </section>
  );
}
