'use client';

import { useEffect, useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadSettings } from './effect/workspaceClient';

interface I18nProviderProps {
  children: React.ReactNode;
  /** Language the server rendered with (root layout). Applied synchronously on
   *  the first render, so neither SSR nor hydration paints the English default
   *  first. The settings fetch below still runs, as a correction for `auto`
   *  when the browser and Accept-Language disagree. */
  initialLanguage?: string;
}

/** Broadcast language change to all child iframes */
function broadcastToIframes(lang: string) {
  const iframes = document.querySelectorAll('iframe');
  for (const iframe of iframes) {
    try {
      iframe.contentWindow?.postMessage({ type: 'cockpit:language-change', lang }, '*');
    } catch { /* cross-origin, ignore */ }
  }
}

/** Resolve effective language: 'auto' → browser detection, otherwise use as-is */
function resolveLanguage(setting: string): string {
  if (setting === 'auto' || !setting) {
    return navigator.language.startsWith('zh') ? 'zh' : 'en';
  }
  return setting;
}

/** The desktop app (desktop/) draws its rail, menu and dialogs in this language. Its preload
 *  defines `cockpitDesktop` on the top window only, so browsers and frames skip this. */
function reportToDesktopApp(lang: string) {
  (window as Window & { cockpitDesktop?: { setLanguage?: (lang: string) => void } }).cockpitDesktop?.setLanguage?.(lang);
}

export function I18nProvider({ children, initialLanguage }: I18nProviderProps) {
  // Lazy initializer = runs once, during the first render, before any child
  // reads a translation. Resources are bundled, so the switch is synchronous.
  useState(() => {
    if (initialLanguage && i18n.language !== initialLanguage) i18n.changeLanguage(initialLanguage);
    return null;
  });

  // Fetch language from backend on mount, then apply
  useEffect(() => {
    BrowserRuntime.runPromiseExit(loadSettings()).then((exit) => {
      const setting = exit._tag === 'Success' ? exit.value.language : 'auto';
      const lang = resolveLanguage(setting || 'auto');
      if (i18n.language !== lang) {
        i18n.changeLanguage(lang);
      }
      // Here too: it is no change when the server already rendered in it.
      reportToDesktopApp(lang);
    });
  }, []);

  // When language changes, broadcast to all iframes
  useEffect(() => {
    const handler = (lang: string) => { broadcastToIframes(lang); reportToDesktopApp(lang); };
    i18n.on('languageChanged', handler);
    return () => { i18n.off('languageChanged', handler); };
  }, []);

  // Listen for language change from parent window (when this page is inside an iframe)
  useEffect(() => {
    if (window === window.parent) return;
    const handler = (e: MessageEvent) => {
      if (e.data?.type === 'cockpit:language-change' && e.data.lang) {
        if (i18n.language !== e.data.lang) {
          i18n.changeLanguage(e.data.lang);
        }
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      {children}
    </I18nextProvider>
  );
}
