'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { isImeKey } from './imeKey';
import { useLayoutMode, useTouchScreen } from './layoutMode';
import { useEdgeSwipeBack, useHistoryBackClose } from './overlayDismiss';
import { Portal } from './Portal';

const WIDTH = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' };
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

const visibleStops = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);

/** Focuses the first control that really takes it. */
const focusFirst = (stops: HTMLElement[]) => stops.some((el) => { el.focus(); return document.activeElement === el; });

/** The element with the keyboard focus, or null: a button that was only clicked is none to go
 *  back to, focusing it after Esc leaves a ring nobody asked for (see blurActiveElement). */
const keyboardFocus = () => {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  return el instanceof HTMLElement && el.matches(':focus-visible') ? el : null;
};

/**
 * Open dialogs of this document, innermost last: only that one answers the keyboard. It knows
 * neither panels nor the older overlays; the limits are in docs/UI.md.
 */
const openDialogs: symbol[] = [];

export interface DialogProps {
  title: ReactNode;
  /** Every way out ends here: ✕, Esc, the backdrop, and on a phone Back and the edge swipe. */
  onClose: () => void;
  /** Asked before any of them, e.g. confirm() when there is unsaved input. False keeps the dialog. */
  canClose?: () => boolean | Promise<boolean>;
  /** The submit is running: the dialog stays until it ends. */
  pending?: boolean;
  size?: keyof typeof WIDTH;
  /**
   * The buttons, main action last. The function form gets the guarded close: use it for
   * Cancel, which calling `onClose` directly would let skip `canClose` and `pending`.
   */
  footer?: ReactNode | ((requestClose: () => void) => ReactNode);
  children: ReactNode;
}

/**
 * A modal for a form or a short detail; mount it to open it. For a yes/no question use
 * `confirm()`, for a full-height list or viewer the shells in modalShell.ts.
 *
 * Focus goes to the first control of the body (or an autoFocus one), stays inside, and
 * returns to where the keyboard was.
 */
export function Dialog(props: DialogProps) {
  // Read before the body mounts: an autoFocus in it moves the focus ahead of every effect.
  const [opener] = useState(keyboardFocus);
  // The layer's effects need its element, which exists only once Portal has a target.
  return <Portal><DialogLayer {...props} opener={opener} /></Portal>;
}

function DialogLayer({ title, onClose, canClose, pending = false, size = 'md', footer, children, opener }: DialogProps & { opener: HTMLElement | null }) {
  const { t } = useTranslation();
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  const asking = useRef(false);
  const latest = useRef({ onClose, canClose, pending });
  useEffect(() => { latest.current = { onClose, canClose, pending }; });

  /**
   * Every way out comes here, at any moment: open → asking → closed, or back to open. So
   * first undo what the way out did to the overlay, and after waiting read everything again.
   */
  const requestClose = useCallback(async () => {
    const overlay = overlayRef.current;
    if (!overlay) return; // closed already, e.g. by ✕ while an edge swipe was finishing
    const { canClose: ask, pending: busy } = latest.current;
    if (busy || ask || asking.current) overlay.style.transform = ''; // slid off by an edge swipe
    if (busy || asking.current) return;
    if (ask) {
      asking.current = true;
      let allowed = false;
      try {
        allowed = await ask();
      } catch (error) {
        console.error('[Dialog] canClose failed, the dialog stays open:', error);
      } finally {
        asking.current = false;
      }
      if (!overlayRef.current) return;
      if (!allowed || latest.current.pending) {
        if (document.activeElement === document.body) panelRef.current?.focus();
        return;
      }
    }
    latest.current.onClose();
  }, []);
  useEdgeSwipeBack(overlayRef, requestClose);
  // Touch as well as narrow: a phone on its side is wide, and has the same Back.
  const compact = useLayoutMode() === 'compact';
  const touch = useTouchScreen();
  useHistoryBackClose(requestClose, compact || touch, true);

  useEffect(() => {
    if (!overlayRef.current!.contains(document.activeElement) && !focusFirst(visibleStops(bodyRef.current!))) panelRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, [opener]);

  useEffect(() => {
    const self = Symbol('dialog');
    openDialogs.push(self);
    // Capture, so Escape does not also reach a modal below that listens in the bubble phase.
    // confirm() and MenuSelect capture on the window and come first.
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      if (openDialogs[openDialogs.length - 1] !== self) return;
      const overlay = overlayRef.current;
      const active = document.activeElement;
      // Focus in another panel: the key is meant for that panel.
      if (!overlay || (active !== document.body && !overlay.contains(active))) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void requestClose();
        return;
      }
      const stops = visibleStops(overlay);
      const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (active === edge || !stops.includes(active as HTMLElement)) {
        e.preventDefault();
        (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      openDialogs.splice(openDialogs.indexOf(self), 1);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [requestClose]);

  return (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      // A text selection dragged out of the panel ends on the backdrop: only a press that began there closes.
      onPointerDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (pressedBackdrop.current && e.target === e.currentTarget) void requestClose(); }}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={`flex max-h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-lv3 focus:outline-none motion-safe:animate-[confirmScaleIn_0.15s_ease-out] ${WIDTH[size]}`}>
        <div className="flex flex-shrink-0 items-center gap-3 border-b border-border py-2 pl-4 pr-2">
          <h2 id={titleId} className="min-w-0 flex-1 wrap-anywhere text-title font-medium text-foreground">{title}</h2>
          <button type="button" onClick={() => void requestClose()} aria-label={t('common.close')} title={t('common.close')} aria-disabled={pending || undefined}
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-active aria-disabled:cursor-not-allowed aria-disabled:opacity-50 touch:h-11 touch:w-11">
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto p-4 text-body text-foreground">{children}</div>
        {footer && (
          <div className="flex flex-shrink-0 flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
            {typeof footer === 'function' ? footer(() => void requestClose()) : footer}
          </div>
        )}
      </div>
    </div>
  );
}
