import { useCallback, useEffect, useRef } from 'react';

/** Drawn outside React, over everything: answering one belongs to whatever asked. */
const OVERLAYS = '[role="alertdialog"], #toast-container';
/** From a project pane to the workspace window around it: the person pressed in here. */
const PROJECT_PRESSED = 'PROJECT_PRESSED';

/**
 * Tells the workspace about every press in this project pane, whose events do not leave its
 * iframe. The workspace cannot tell by itself: all it sees is focus moving into the pane, and
 * a pane also takes focus with nobody pressing (its composer, when the project first loads).
 */
export function reportPresses(win: Window): () => void {
  if (win.parent === win) return () => {};
  const report = () => win.parent.postMessage({ type: PROJECT_PRESSED }, '*');
  let frame = 0;
  // A page embedded in the pane (HTML preview, browser bubble) shows up only as lost focus:
  // a press when the pointer is on it, its own doing otherwise.
  const onBlur = () => {
    win.cancelAnimationFrame(frame);
    // The focused element is settled a moment later.
    frame = win.requestAnimationFrame(() => {
      const el = win.document.activeElement;
      if (el?.tagName === 'IFRAME' && el.matches(':hover')) report();
    });
  };
  win.addEventListener('pointerdown', report, true);
  win.addEventListener('blur', onBlur);
  return () => {
    win.cancelAnimationFrame(frame);
    win.removeEventListener('pointerdown', report, true);
    win.removeEventListener('blur', onBlur);
  };
}

export function useReportPresses(): void {
  useEffect(() => reportPresses(window), []);
}

/** Calls `onOutside` for a press that did not set `inside.current`, in this window or in a project pane. */
export function watchPressOutside(win: Window, inside: { current: boolean }, onOutside: () => void): () => void {
  // Until a press starts, a release belongs to the one that opened us.
  inside.current = true;
  const onDown = (e: PointerEvent) => { inside.current = !!(e.target as Element | null)?.closest?.(OVERLAYS); };
  const onUp = () => {
    if (!inside.current) onOutside();
    inside.current = true;
  };
  const onMessage = (e: MessageEvent) => { if (e.data?.type === PROJECT_PRESSED) onOutside(); };
  // Capture on window: first to see the press, and nothing below can stop it.
  win.addEventListener('pointerdown', onDown, true);
  win.addEventListener('pointerup', onUp, true);
  win.addEventListener('message', onMessage);
  return () => {
    win.removeEventListener('pointerdown', onDown, true);
    win.removeEventListener('pointerup', onUp, true);
    win.removeEventListener('message', onMessage);
  };
}

/**
 * Calls `onOutside` when the person presses anywhere but the elements that carry the
 * returned handler, project panes included (they report theirs: `useReportPresses`).
 *
 * "Inside" follows the React tree, not the DOM: menus and dialogs an element opens are
 * portaled to the body, yet a press in them still passes its capture handler. It is
 * decided on the press and acted on at the release, so a text selection that ends
 * outside does not count, nor does a menu that is gone by then.
 */
export function usePressOutside(active: boolean, onOutside: () => void): () => void {
  const inside = useRef(false);
  useEffect(() => (active ? watchPressOutside(window, inside, onOutside) : undefined), [active, onOutside]);
  return useCallback(() => { inside.current = true; }, []);
}
