'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Unplug } from 'lucide-react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { closePort, openPort } from '@cockpit/shared-api';
import { FrameEdgeSwipeStrip, isCompactViewport, isImeKey, Portal, toast, useOverlayDismiss } from '@cockpit/shared-ui';
import { serviceAddress, type LocalServiceTarget, type OpenPortFailure } from '@cockpit/shared-utils/localService';

const buttonClass = 'inline-flex min-h-10 items-center justify-center rounded-lg px-4 py-2 text-sm transition-colors disabled:opacity-50';
const plainClass = `${buttonClass} border border-border text-foreground hover:bg-hover`;
const primaryClass = `${buttonClass} bg-brand text-white hover:bg-brand/90`;
const iconClass = 'inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50';

type Step =
  | { readonly at: 'checking' | 'opening' }
  | { readonly at: 'ask'; readonly failure?: OpenPortFailure }
  /** Shown right here on a phone. */
  | { readonly at: 'page'; readonly url: string }
  /** A new window needs a tap of its own, or it is blocked as a popup. */
  | { readonly at: 'link'; readonly url: string; readonly cockpit: boolean };

/**
 * A localhost link tapped on another device: asks once, opens the port, shows the page. One
 * overlay from the question to the page, so it is one entry in the history and one thing to dismiss.
 *
 * Only a yes opens the port and only its close button closes it. Dismissing the overlay does
 * neither: another device may be using the port, and a phone that lost its connection cannot
 * take back what the server already did.
 *
 * The page is another origin, so it reaches nothing of Cockpit. The new-window link is for a page
 * whose script refuses a frame, or one that leads to another site that does (an external login).
 */
export function LocalServiceOverlay({ target, onClose }: { target: LocalServiceTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>({ at: 'checking' });
  const [closing, setClosing] = useState(false);

  useOverlayDismiss(rootRef, onClose);

  const mountedRef = useRef(false);
  const request = useCallback(async (confirmed: boolean) => {
    const exit = await BrowserRuntime.runPromiseExit(openPort(target, confirmed));
    if (!mountedRef.current) return;
    if (exit._tag === 'Failure') {
      setStep({ at: 'ask', failure: confirmed ? 'error' : undefined });
      return;
    }
    const { ports, failure } = exit.value;
    const key = serviceAddress(target);
    const opened = ports.find((port) => serviceAddress(port) === key);
    if (failure === 'cockpit') {
      setStep({ at: 'link', url: window.location.origin + target.path, cockpit: true });
    } else if (failure || !opened) {
      setStep({ at: 'ask', failure: failure === 'closed' ? undefined : failure ?? 'error' });
    } else {
      const url = opened.url + target.path;
      setStep(isCompactViewport() ? { at: 'page', url } : { at: 'link', url, cockpit: false });
    }
  }, [target]);

  // A port that is open already needs no question; this request never opens one.
  useEffect(() => {
    mountedRef.current = true;
    void request(false);
    return () => { mountedRef.current = false; };
  }, [request]);

  function open() {
    setStep({ at: 'opening' });
    void request(true);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e) || e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  async function close() {
    setClosing(true);
    const exit = await BrowserRuntime.runPromiseExit(closePort(target));
    if (exit._tag === 'Success') {
      onClose();
      return;
    }
    toast(t('settings.openedPorts.closeFailed'), 'error');
    setClosing(false);
  }

  const address = serviceAddress(target);
  const isPage = step.at === 'page';
  const busy = step.at === 'checking' || step.at === 'opening';
  const failure = step.at === 'ask' ? step.failure : undefined;
  return (
    <Portal>
      <div ref={rootRef} role="dialog" aria-modal="true" aria-label={isPage ? address : t('localService.title', { address })}
        className={`fixed inset-0 z-[200] flex ${isPage ? 'flex-col bg-card' : 'items-center justify-center bg-scrim'}`}
        onMouseDown={(e) => { if (!isPage && e.target === e.currentTarget) onClose(); }}>
        {isPage ? (
          <>
            <div className="flex shrink-0 items-center gap-1 border-b border-border py-1 pl-4 pr-2">
              <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{address}</span>
              <button type="button" className={iconClass} disabled={closing} onClick={close}
                title={t('localService.close')} aria-label={t('localService.close')}>
                <Unplug className="h-4 w-4" />
              </button>
              <a className={iconClass} href={step.url} target="_blank" rel="noopener noreferrer"
                title={t('browser.openInNewWindow')} aria-label={t('browser.openInNewWindow')}>
                <ExternalLink className="h-4 w-4" />
              </a>
              <button type="button" className={iconClass} onClick={onClose} aria-label={t('common.close')}>✕</button>
            </div>
            <div className="relative min-h-0 flex-1">
              <iframe src={step.url} title={address} className="h-full w-full border-0 bg-white" allow="clipboard-write; fullscreen" />
              <FrameEdgeSwipeStrip />
            </div>
          </>
        ) : (
          <div className="mx-4 w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-lv3">
            <h2 className="mb-2 text-base font-medium text-foreground">{t('localService.title', { address })}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t(step.at === 'opening' ? 'localService.opening' : step.at !== 'link' ? 'localService.ask'
                : step.cockpit ? 'localService.cockpit' : 'localService.opened')}
            </p>
            {failure && (
              <p role="alert" className="mt-3 text-sm leading-relaxed text-foreground">
                {failure === 'notListening' || failure === 'otherAddress'
                  ? t(`localService.${failure}`, { address }) : t(`settings.tailscaleServe.${failure}`)}
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              {step.at === 'link' && !step.cockpit
                ? <button type="button" className={plainClass} disabled={closing} onClick={close}>{t('localService.close')}</button>
                : <button type="button" className={plainClass} onClick={onClose}>{t(step.at === 'opening' ? 'common.close' : 'common.cancel')}</button>}
              {step.at === 'link' ? (
                <a className={primaryClass} href={step.url} target="_blank" rel="noopener noreferrer" onClick={onClose}>{t('localService.view')}</a>
              ) : (
                <button type="button" className={primaryClass} disabled={busy} onClick={open}>
                  {t(busy ? 'common.loading' : 'localService.open')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </Portal>
  );
}
