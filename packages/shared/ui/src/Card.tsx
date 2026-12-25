'use client';

import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

const CARD = 'min-w-0 wrap-anywhere rounded-lg border bg-card text-card-foreground';

/** A bordered surface that groups content. */
export function Card({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`${CARD} border-border p-4 ${className}`}>{children}</div>;
}

/**
 * A card that is one button. Nothing clickable goes inside it. Pass `selected` (true or
 * false) only when cards are a choice; it shows a tick as well as the colour.
 */
export function CardButton({ onClick, selected, disabled, className = '', children }: {
  onClick: () => void;
  selected?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={selected}
      className={`${CARD} relative block w-full p-4 text-left transition-colors enabled:hover:bg-hover enabled:active:bg-active disabled:cursor-not-allowed disabled:opacity-50 ${selected ? 'border-brand' : 'border-border'} ${selected === undefined ? '' : 'pr-10'} ${className}`}>
      {selected && <Check aria-hidden className="absolute right-3 top-3 h-4 w-4 text-brand" />}
      {children}
    </button>
  );
}
