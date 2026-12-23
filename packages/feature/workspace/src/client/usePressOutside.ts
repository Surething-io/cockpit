import { useCallback, useEffect, useRef } from 'react';

/** Marks the project panes' iframes: a press in one reaches this window only as lost focus. */
export const PROJECT_FRAME = { 'data-project-frame': '' };

/** Drawn outside React, over everything: answering one belongs to whatever asked. */
const OVERLAYS = '[role="alertdialog"], #toast-container';

/**
 * Calls `onOutside` when the person presses anywhere but the elements that carry the
 * returned handler, project panes included.
 *
 * "Inside" follows the React tree, not the DOM: menus and dialogs an element opens are
 * portaled to the body, yet a press in them still passes its capture handler. It is
 * decided on the press and acted on at the release, so a text selection that ends
 * outside does not count, nor does a menu that is gone by then.
 */
export function usePressOutside(active: boolean, onOutside: () => void): () => void {
  const inside = useRef(false);
  useEffect(() => {
    if (!active) return;
    // Until a press starts, a release belongs to the one that opened us.
    inside.current = true;
    const onDown = (e: PointerEvent) => { inside.current = !!(e.target as Element | null)?.closest?.(OVERLAYS); };
    const onUp = () => {
      if (!inside.current) onOutside();
      inside.current = true;
    };
    let frame = 0;
    const onBlur = () => {
      // The focused element is settled a moment later. Leaving for another app also
      // blurs the window, but then the document has no focus at all.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (document.hasFocus() && document.activeElement?.matches('[data-project-frame]')) onOutside();
      });
    };
    // Capture on window: first to see the press, and nothing below can stop it.
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [active, onOutside]);
  return useCallback(() => { inside.current = true; }, []);
}
