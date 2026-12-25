'use client';

import { createContext, useCallback, useState, type ReactNode } from 'react';
import type { LocalServiceTarget } from '@cockpit/shared-utils/localService';
import { LocalServiceOverlay } from './LocalServiceOverlay';

/** Shows the service a tapped localhost link names; null where nothing hosts it. */
export const LocalServiceContext = createContext<((target: LocalServiceTarget) => void) | null>(null);

/**
 * Holds the overlay for a whole message list. A message cannot: its row is replaced when a
 * streamed reply becomes history, which would take the open page away.
 */
export function LocalServiceHost({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<LocalServiceTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  return (
    <LocalServiceContext.Provider value={setTarget}>
      {children}
      {target && <LocalServiceOverlay target={target} onClose={close} />}
    </LocalServiceContext.Provider>
  );
}
