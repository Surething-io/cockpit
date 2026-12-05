'use client';

import { useSyncExternalStore } from 'react';

/**
 * Is this window narrow? One answer, asked here only (layoutMode.test.ts keeps
 * it that way).
 *
 * The breakpoint is the one public/boot.js uses to send a phone-width top
 * window to /m: below it the desktop layout does not fit. A user can still
 * force the desktop UI on a phone (the /m "Desktop" action), and every desktop
 * surface that adapts — one chat pane instead of a split, a collapsed diff
 * sidebar — reads this to do so.
 *
 * matchMedia measures the window it runs in, so inside a project iframe it
 * answers for the iframe: the width the pane actually has.
 */
export const COMPACT_MAX_WIDTH = 767;
export const COMPACT_QUERY = `(max-width: ${COMPACT_MAX_WIDTH}px)`;

export type LayoutMode = 'compact' | 'regular';

/** For event handlers and initial state; components re-render through useLayoutMode. */
export function isCompactViewport(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.(COMPACT_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(COMPACT_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Server render and hydration assume a regular window, so markup agrees; a narrow one re-renders after. */
export function useLayoutMode(): LayoutMode {
  return useSyncExternalStore(subscribe, () => (isCompactViewport() ? 'compact' : 'regular'), () => 'regular');
}

/**
 * A finger, not a mouse: a phone or tablet whatever its width. A foldable or a
 * tablet is often wider than the compact breakpoint and still a touch device,
 * so "offer the phone UI" asks this as well as useLayoutMode.
 */
export const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

function subscribeTouch(onChange: () => void): () => void {
  const query = window.matchMedia(TOUCH_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function useTouchScreen(): boolean {
  return useSyncExternalStore(subscribeTouch, () => !!window.matchMedia?.(TOUCH_QUERY).matches, () => false);
}
