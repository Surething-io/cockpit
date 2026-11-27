'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * TooltipProvider — single global handler for every `data-tooltip` attribute
 * across the app.
 *
 * Mounted once at the root (above all panels) so the rendered popover lives
 * in `document.body` and `position: fixed` stays viewport-relative regardless
 * of any panel `transform: translateX(...)`.
 *
 * Components opt in two ways — both routes hit this single render path:
 *
 *   1. Add `data-tooltip="..."` directly to any element.
 *      (Cheap — no React state, no per-element listeners. Use this in
 *      large lists/trees where allocating a wrapper per row matters.)
 *
 *   2. Use `<Tooltip content="..."><Child/></Tooltip>` — the wrapper
 *      forwards `data-tooltip` to its child via `cloneElement`. Same
 *      ergonomics as before, no behavior change at call sites.
 *
 * Visual: one popover style for the whole app — change once, everything updates.
 * The text is in the UI font: most tips are labels, titles and messages, often
 * Chinese, which a monospace stack renders spaced out. A tip that shows code — a
 * command, a signature, SQL — adds `data-tooltip-mono` beside `data-tooltip`.
 */

const SHOW_DELAY_MS = 300;

interface TooltipState {
  text: string;
  mono: boolean;
  x: number;
  y: number;
}

function findTooltip(target: EventTarget | null): { text: string; mono: boolean } | null {
  let el = target as HTMLElement | null;
  while (el) {
    const text = el.dataset?.tooltip;
    if (text) return { text, mono: el.dataset.tooltipMono !== undefined };
    el = el.parentElement;
  }
  return null;
}

export function TooltipProvider() {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const tipRef = useRef<TooltipState | null>(null);
  tipRef.current = tip;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [mounted, setMounted] = useState(false);

  // Avoid hydration mismatch — Portal target (document.body) only exists client-side.
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const cancelTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const onOver = (e: MouseEvent) => {
      const found = findTooltip(e.target);
      if (!found) {
        cancelTimer();
        if (tipRef.current) setTip(null);
        return;
      }
      // Already showing the same text — just track cursor.
      if (tipRef.current && tipRef.current.text === found.text) {
        setTip({ ...found, x: e.clientX, y: e.clientY });
        return;
      }
      // New target — schedule the show.
      cancelTimer();
      const x = e.clientX;
      const y = e.clientY;
      timerRef.current = setTimeout(() => {
        setTip({ ...found, x, y });
        timerRef.current = null;
      }, SHOW_DELAY_MS);
    };

    const onMove = (e: MouseEvent) => {
      // Skip the parent walk on every pixel move when no tip is showing —
      // mouseover already handles target changes.
      if (!tipRef.current) return;
      const found = findTooltip(e.target);
      if (!found) {
        cancelTimer();
        setTip(null);
        return;
      }
      setTip({ ...found, x: e.clientX, y: e.clientY });
    };

    const onLeave = () => {
      cancelTimer();
      if (tipRef.current) setTip(null);
    };

    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', onLeave);
    // Hide immediately on any click — the user is acting, not reading.
    document.addEventListener('mousedown', onLeave);

    return () => {
      document.removeEventListener('mouseover', onOver, true);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('mousedown', onLeave);
      cancelTimer();
    };
  }, []);

  // After render, measure the popover and clamp to viewport.
  useLayoutEffect(() => {
    if (!tip || !popoverRef.current) return;
    const rect = popoverRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = tip.x + 12;
    let top = tip.y + 16;
    if (left + rect.width > vw - 8) left = vw - rect.width - 8;
    if (left < 8) left = 8;
    // If we'd overflow the bottom, flip above the cursor instead.
    if (top + rect.height > vh - 8) top = tip.y - rect.height - 8;
    setPos({ left, top });
  }, [tip]);

  if (!mounted || !tip) return null;

  return createPortal(
    <div
      ref={popoverRef}
      /* bg-tooltip, not bg-popover: a tooltip reads as "above the page" by
         contrasting with it, and on --popover it was a white box floating on a
         white page held together only by the brand border. The token inverts —
         dark chip in light mode, a surface lifted above the base in dark — so
         the border is no longer load-bearing and steps down from brand to a
         plain line. shadow-lv3 rather than lv2 because this is the topmost
         layer in the app — above menus (z-9999) and modal dialogs (z-10000)
         alike, or a button's tip inside a dialog renders behind it. It never
         takes the pointer, so sitting on top costs nothing. */
      className={`fixed z-[10001] max-w-[min(80vw,64rem)] px-2 py-1 bg-tooltip text-tooltip-foreground text-xs ${tip.mono ? 'font-mono ' : ''}rounded shadow-lv3 border border-line-1 whitespace-pre-wrap break-words pointer-events-none`}
      style={{ left: pos.left, top: pos.top }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
