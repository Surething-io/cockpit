'use client';

import { Effect, Schedule, Stream } from 'effect';
import { useTranslation } from 'react-i18next';
import { useEffectStream } from '@cockpit/effect-react';
import { loadConnectedDevices } from './effect/workspaceClient';

const updates = Stream.repeatEffectWithSchedule(
  Effect.either(loadConnectedDevices()), Schedule.spaced('3 seconds'),
);

export function ConnectedDevices() {
  const { t } = useTranslation();
  const state = useEffectStream(updates, []);
  const latest = state.status === 'active' ? state.latest : undefined;
  const devices = latest?._tag === 'Right' ? latest.right : undefined;

  return (
    <section className="space-y-2 px-3 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="text-xs font-medium text-foreground">{t('settings.connectedDevices.title')}</h4>
        {devices && devices.length > 0 && (
          <p className="text-xs tabular-nums text-muted-foreground">{t('settings.connectedDevices.online', { count: devices.length })}</p>
        )}
      </div>
      {state.status === 'loading' && <p className="text-xs text-muted-foreground">{t('common.loading')}</p>}
      {(latest?._tag === 'Left' || state.status === 'error') && (
        <p role="status" className="text-xs text-muted-foreground">{t('settings.connectedDevices.loadFailed')}</p>
      )}
      {devices?.length === 0 && <p className="text-xs text-muted-foreground">{t('settings.connectedDevices.empty')}</p>}
      {devices && devices.length > 0 && (
        <ul className="divide-y divide-border">
          {devices.map(({ id, platform, browser, address, transport, connections }) => (
            <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
              <span className="text-xs font-medium text-foreground">
                {platform === 'unknown' ? t('settings.connectedDevices.unknownDevice') : platform}
                {browser && ` · ${browser}`}
              </span>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span className={address ? 'min-w-0 font-mono [overflow-wrap:anywhere]' : undefined}>
                  {address ?? t('settings.connectedDevices.unknownAddress')}
                </span>
                <span>{t(`settings.connectedDevices.${transport}`)}</span>
                {connections > 1 && <span className="text-xs text-muted-foreground">{t('settings.connectedDevices.connections', { count: connections })}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
