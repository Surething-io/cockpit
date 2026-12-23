'use client';

/** The clock on the sidebar's Settings row. Off until turned on in Settings. */
import { memo, useEffect, useState } from 'react';
import { Effect, Fiber } from 'effect';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { onSettingsChanged } from '@cockpit/shared-api';
import { loadSettings } from './effect/workspaceClient';
import { clockText, untilNextMinute } from './clockText';

/** The chosen zone ('' = this device's), or null while the clock is off. */
function useClockZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      BrowserRuntime.runFork(loadSettings().pipe(
        Effect.tap((s) => Effect.sync(() => setZone(s.sidebarClock ? s.sidebarClockTimeZone ?? '' : null))),
        Effect.orElse(() => Effect.void),
      ));
    };
    load();
    return onSettingsChanged(load);
  }, []);
  return zone;
}

export const SidebarClock = memo(function SidebarClock({ className = '' }: { className?: string }) {
  const zone = useClockZone();
  return zone === null ? null : <Clock zone={zone} className={className} />;
});

/** Its own component, so a tick renders these few characters and nothing else. */
function Clock({ zone, className }: { zone: string; className: string }) {
  const { i18n } = useTranslation();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = Effect.sync(() => setNow(new Date()));
    const nextMinute = Effect.suspend(() => Effect.sleep(untilNextMinute(Date.now())));
    const fiber = BrowserRuntime.runFork(Effect.forever(Effect.zipRight(nextMinute, tick)));
    // Timers stop while the computer sleeps or the tab is hidden: be right again at first sight.
    const onVisible = () => { if (!document.hidden) setNow(new Date()); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      BrowserRuntime.runFork(Fiber.interrupt(fiber));
    };
  }, []);
  const { time, detail } = clockText(now, zone, i18n.language);
  return <time dateTime={now.toISOString()} title={detail} className={`tabular-nums text-muted-foreground ${className}`}>{time}</time>;
}
