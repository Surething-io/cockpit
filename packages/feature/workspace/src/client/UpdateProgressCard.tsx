'use client';

/**
 * Top-level floating card for a self-update in flight.
 *
 * Deliberately NOT a toast and NOT the sidebar popover it replaces. An update
 * takes tens of seconds to minutes, during which the server is gone; the two
 * things the user needs are (a) confirmation that something is still happening
 * and (b) a way out if it isn't. Both have to survive the popover closing, the
 * sidebar collapsing, and a page reload — so this renders from Providers,
 * outside the three-panel container, and never auto-dismisses.
 *
 * Only the managed archive transfer can report a percentage. Installation and
 * restart still show elapsed time and the previous installation's duration.
 *
 * This is also the single place in the app that offers a reload. It absorbs
 * useServerBuildGuard — an update this tab never started (`cockpit update` from
 * a terminal, another tab, a manual reinstall + restart) leaves no progress
 * state to show, only a changed build or server ID. Showing that in a separate
 * banner used to produce two Reload buttons when a self-update finished.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@cockpit/shared-ui';
import {
  dismissUpdateProgress,
  getUpdateProgress,
  restoreUpdateProgress,
  startSelfUpdate,
  subscribeUpdateProgress,
  type UpdateProgressState,
} from './updateProgressStore';
import { useServerBuildGuard } from './useServerBuildGuard';

const IN_FLIGHT: ReadonlySet<UpdateProgressState['stage']> = new Set([
  'preparing',
  'downloading',
  'verifying',
  'installing',
  'repairing',
  'rolling-back',
  'restarting',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function Spinner() {
  return (
    <svg className="h-4 w-4 flex-shrink-0 animate-spin text-brand" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth={4} />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export function UpdateProgressCard() {
  const { t } = useTranslation();
  const progress = useSyncExternalStore(
    subscribeUpdateProgress,
    getUpdateProgress,
    // Server snapshot: nothing is ever in flight during SSR.
    getUpdateProgress
  );
  const [now, setNow] = useState(() => Date.now());
  const restored = useRef(false);
  const [staleDismissed, setStaleDismissed] = useState(false);

  /**
   * Top-level window only.
   *
   * Every project pane is an <iframe> loading Cockpit itself (Workspace.tsx),
   * so this component — and its whole Providers tree — is mounted once per open
   * project as well as in the parent. Each frame is a separate JS context with
   * its OWN module-level store, and each iframe is `absolute inset-0` in a pane
   * whose right edge IS the window's right edge, so every one of them renders a
   * card at the same `top-4 right-4` and they stack on top of each other.
   *
   * Worse than duplicate pixels: only the parent runs the update, so the iframe
   * copies have no progress state and fall through to the stale-build branch —
   * two different messages overlapping.
   *
   * Read in an effect rather than during render: `window` does not exist during
   * SSR, and returning different markup on the first client render would be a
   * hydration mismatch.
   */
  const [isTopWindow, setIsTopWindow] = useState(false);
  const serverChange = useServerBuildGuard(isTopWindow);
  useEffect(() => {
    setIsTopWindow(window.self === window.top);
  }, []);

  // Recover a failed (or still-running) update the reload threw away. Gated on
  // the same flag so the iframes do not each start their own poll loop.
  useEffect(() => {
    if (!isTopWindow || restored.current) return;
    restored.current = true;
    void restoreUpdateProgress();
  }, [isTopWindow]);

  const inFlight = progress.visible && IN_FLIGHT.has(progress.stage);

  // One interval, only while something is actually running — a card sitting on
  // a terminal state must not keep waking the tab up.
  useEffect(() => {
    if (!inFlight) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [inFlight]);

  const copyCommand = useCallback(() => {
    navigator.clipboard.writeText(progress.fixCommand);
    toast(t('workspace.updateCardFixCopied'));
  }, [progress.fixCommand, t]);

  // Our own flow wins: while it is running it already reports the restart, and
  // the server guard would otherwise fire mid-update and say the same thing
  // twice.
  const stalePrompt = !progress.visible && serverChange !== null && !staleDismissed;
  if (!isTopWindow || (!progress.visible && !stalePrompt)) return null;

  const elapsedSec = progress.startedAt ? Math.max(0, Math.round((now - progress.startedAt) / 1000)) : 0;
  const baselineSec = progress.baselineMs ? Math.round(progress.baselineMs / 1000) : null;
  const succeeded = stalePrompt || progress.stage === 'done';
  const terminal = stalePrompt || !IN_FLIGHT.has(progress.stage);
  const showReload = stalePrompt || (progress.stage === 'done' && !progress.upToDate);
  const download = progress.stage === 'downloading' ? progress.download : null;
  const totalBytes = download?.totalBytes;
  const percent = download && totalBytes && download.receivedBytes <= totalBytes
    ? Math.floor(download.receivedBytes * 100 / totalBytes)
    : null;

  const title = (() => {
    if (stalePrompt) {
      return t(serverChange === 'restarted' ? 'workspace.serverReloadAfterRestart' : 'workspace.serverRestarted');
    }
    switch (progress.stage) {
      case 'preparing':
        return t('workspace.updateCardPreparing');
      case 'downloading':
        return t('workspace.updateCardDownloading');
      case 'verifying':
        return t('workspace.updateCardVerifying');
      case 'installing':
        return t(progress.managed ? 'workspace.updateCardInstallingRelease' : 'workspace.updateCardInstalling');
      case 'repairing':
        return t('workspace.updateCardRepairing');
      case 'rolling-back':
        return t('workspace.updateCardRollingBack');
      case 'restarting':
        return t('workspace.updateCardRestarting');
      case 'done':
        if (!progress.installedVersion) return t('workspace.updateComplete');
        return progress.upToDate
          ? t('workspace.updateCardUpToDate', { version: progress.installedVersion })
          : t('workspace.updateCardDone', { version: progress.installedVersion });
      case 'failed':
        return t('workspace.updateFailed');
      case 'unconfirmed':
        return t('workspace.updateCardUnconfirmed');
    }
  })();

  return (
    <div
      // Top-right, above the panels, below modals and tooltips: this must stay
      // visible across panel swipes without ever blocking a dialog.
      //
      // z-[110] puts it one step above the toast lane (z-[100]), which shares
      // this exact `top-4` band. Toasts are transient and re-fireable; this
      // card is persistent and is the only route to a failed update's fix
      // command, so if the two ever meet the card must be the one on top.
      // Toasts are also capped at 26rem so they stop short of this column on
      // any normal window — see ToastContainer in shared-ui.
      className="fixed top-4 right-4 z-[110] w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border
                 bg-background/95 p-3 shadow-lv2 backdrop-blur"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-2.5">
        {inFlight ? (
          <Spinner />
        ) : succeeded ? (
          <svg className="h-4 w-4 flex-shrink-0 text-brand" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        ) : (
          <svg
            className={`h-4 w-4 flex-shrink-0 ${progress.stage === 'unconfirmed' ? 'text-muted-foreground' : 'text-destructive'}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
        )}

        <div className="min-w-0 flex-1">
          <div className="text-sm text-foreground">{title}</div>

          {download && (
            <div className="mt-1.5 text-[11px] text-muted-foreground" aria-live="off">
              {percent !== null && totalBytes != null && (
                <progress
                  className="block h-1.5 w-full accent-brand"
                  aria-label={t('workspace.updateCardDownloading')}
                  value={download.receivedBytes}
                  max={totalBytes}
                />
              )}
              <div className="mt-1 tabular-nums">
                {percent !== null && totalBytes != null
                  ? `${formatBytes(download.receivedBytes)} / ${formatBytes(totalBytes)} (${percent}%)`
                  : t('workspace.updateCardDownloadedSize', { size: formatBytes(download.receivedBytes) })}
                {progress.live && download.bytesPerSecond !== null && (
                  <> · {t('workspace.updateCardDownloadSpeed', { speed: formatBytes(download.bytesPerSecond) })}</>
                )}
              </div>
            </div>
          )}

          {inFlight && (
            <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
              {t('workspace.updateCardElapsed', { seconds: elapsedSec })}
              {baselineSec !== null && (
                <> · {t('workspace.updateCardBaseline', { seconds: baselineSec })}</>
              )}
            </div>
          )}

          {inFlight && !progress.live && (
            <div className="mt-1 text-[11px] leading-snug text-muted-foreground/80">
              {t(progress.managed ? 'workspace.updateCardWaitingForConnection' : 'workspace.updateCardNoLiveStatus')}
            </div>
          )}

          {inFlight && (
            // A foreground `cockpit` does not stay in the foreground across an
            // update: the terminal that owned it is already released by the
            // time the replacement is spawned.
            <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
              {t('workspace.updateRestartNote')}
            </div>
          )}

          {/* `stalePrompt` guard matters: a dismissed failure leaves
              stage === 'failed' behind with visible === false, and the build
              guard could then re-open the card on top of it. */}
          {!stalePrompt && progress.stage === 'failed' && (
            <>
              <div className="mt-1 break-words text-[11px] leading-snug text-muted-foreground">
                {progress.errorCode === 'download-stalled'
                  ? t('workspace.updateCardDownloadStalled') : progress.error}
              </div>
              {progress.rolledBack && (
                <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {t('workspace.updateCardRolledBack')}
                </div>
              )}
              <button
                type="button"
                onClick={() => void startSelfUpdate()}
                className="mt-2 w-full rounded-md bg-primary px-2.5 py-1.5 text-xs
                           text-primary-foreground transition-opacity hover:opacity-90"
              >
                {t('common.retry')}
              </button>
              <div className="mt-2 text-[11px] leading-snug text-muted-foreground">
                {t('workspace.updateCardManualHint')}
              </div>
              {/* The command is rendered, not just copied: a dropped native
                  binary needs `npm uninstall -g … && npm install -g …`, not
                  `cockpit update`, and a copy button whose label does not match
                  what lands on the clipboard is worse than no button. */}
              <code className="mt-1 block break-all rounded bg-hover px-2 py-1.5 text-[11px]
                               leading-snug text-foreground">
                {progress.fixCommand}
              </code>
              <button
                type="button"
                onClick={copyCommand}
                className="mt-1.5 w-full rounded-md border border-border px-2.5 py-1.5 text-xs
                           text-foreground transition-colors hover:bg-hover"
              >
                {t('workspace.updateCardCopyFix')}
              </button>
            </>
          )}

          {!stalePrompt && progress.logPath && (progress.stage === 'failed' || progress.stage === 'unconfirmed') && (
            <div className="mt-1.5 break-all text-[11px] leading-snug text-muted-foreground/80">
              {t('workspace.updateCardLogHint', { path: progress.logPath })}
            </div>
          )}

          {showReload && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 w-full rounded-md bg-primary px-2.5 py-1.5 text-xs
                         text-primary-foreground transition-opacity hover:opacity-90"
            >
              {t('workspace.reloadNow')}
            </button>
          )}
        </div>

        {/* Dismissable only once it has stopped moving: an in-flight update the
            user cannot see is exactly the state this card exists to prevent. */}
        {terminal && (
          <button
            type="button"
            onClick={() => {
              // A completed install may be reported before the socket reconnects.
              if (serverChange || (progress.stage === 'done' && !progress.upToDate)) {
                setStaleDismissed(true);
              }
              if (!stalePrompt) dismissUpdateProgress();
            }}
            aria-label={t('common.close')}
            className="-mr-1 -mt-1 rounded p-1 text-muted-foreground transition-colors hover:bg-hover"
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
