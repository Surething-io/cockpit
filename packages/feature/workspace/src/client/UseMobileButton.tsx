'use client';

import React from 'react';
import { Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLayoutMode, useTouchScreen } from '@cockpit/shared-ui';

/**
 * Way back to the phone UI from the desktop workspace — which a phone reaches
 * through /m's "Desktop" action (that also stops boot.js from redirecting
 * here; landing on /m clears the choice again, see boot.js).
 *
 * A floating bubble in the top-right corner, mounted at the root of the
 * project page (TabManager) — so it is there wherever the desktop UI is, inside
 * the workspace shell and on a /project page opened on its own (a session
 * link) — and by the empty workspace when no project is open. Outside the
 * swipeable panels on purpose: they move by `transform`, which would make a
 * `position: fixed` child scroll with a panel instead of staying in the corner.
 * Offered on a narrow window or any touch screen — a foldable or a tablet is
 * often wider than the compact breakpoint. It lands on the /m session list
 * (not the open session: the list is where a phone starts) and navigates the
 * whole window, not just this project's iframe.
 */
export function UseMobileButton() {
  const { t } = useTranslation();
  const compact = useLayoutMode() === 'compact';
  const touch = useTouchScreen();
  if (!compact && !touch) return null;

  const open = () => (window.top ?? window).location.assign('/m');
  return (
    <button
      type="button"
      onClick={open}
      title={t('mobile.useMobile')}
      aria-label={t('mobile.useMobile')}
      className="fixed right-2 top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card/90 text-brand shadow-lv2 backdrop-blur transition-colors hover:bg-hover active:bg-active"
    >
      <Smartphone className="h-5 w-5" />
    </button>
  );
}
