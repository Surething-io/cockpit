'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { closePort } from '@cockpit/shared-api';
import { serviceAddress, type LocalService } from '@cockpit/shared-utils/localService';
import { toast } from '@cockpit/shared-ui';
import { refreshOpenedPorts, useOpenedPorts } from './useRemoteAccessStatus';

/**
 * Ports opened from a localhost link on another device; shown while there are any, or while that is
 * unknown. Whoever is signed in may open one, so this stands outside the settings only the machine
 * itself can read.
 */
export function OpenedPortsSettings({ buttonClass }: { buttonClass: string }) {
  const { t } = useTranslation();
  const { status, failed } = useOpenedPorts();
  const [closing, setClosing] = useState<string | null>(null);
  if (!failed && !status?.ports.length) return null;

  async function close(service: LocalService) {
    setClosing(serviceAddress(service));
    const exit = await BrowserRuntime.runPromiseExit(closePort(service));
    if (exit._tag === 'Failure') toast(t('settings.openedPorts.closeFailed'), 'error');
    refreshOpenedPorts();
    setClosing(null);
  }

  return (
    <section className="space-y-2.5 rounded-lg border border-border px-3 py-3">
      <h4 className="text-xs font-medium text-foreground">{t('settings.openedPorts.title')}</h4>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.openedPorts.description')}</p>
      {failed && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs text-foreground">
          {t('settings.openedPorts.loadFailed')}
          <button type="button" className={buttonClass} onClick={refreshOpenedPorts}>{t('settings.openedPorts.reload')}</button>
        </div>
      )}
      <ul className="space-y-1.5">
        {status?.ports.map((service) => (
          <li key={serviceAddress(service)} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-muted/50 px-2.5 py-2">
            <div className="min-w-0 text-xs [overflow-wrap:anywhere]">
              <code className="text-foreground">{serviceAddress(service)}</code>
              <span className="text-muted-foreground"> → {service.url}</span>
            </div>
            <button type="button" className={buttonClass} disabled={closing !== null} onClick={() => close(service)}>
              {t('localService.close')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
