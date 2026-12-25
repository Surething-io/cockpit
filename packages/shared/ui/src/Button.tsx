'use client';

import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'text' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

// Written out in full: Tailwind scans source text and never sees an interpolated class name.
const VARIANT: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-brand text-on-brand not-aria-disabled:hover:bg-brand/90 not-aria-disabled:active:bg-brand/80',
  secondary: 'border-input text-foreground not-aria-disabled:hover:bg-hover not-aria-disabled:active:bg-active',
  text: 'border-transparent text-muted-foreground not-aria-disabled:hover:bg-hover not-aria-disabled:hover:text-foreground not-aria-disabled:active:bg-active',
  danger: 'border-transparent bg-destructive text-destructive-foreground not-aria-disabled:hover:bg-destructive/90 not-aria-disabled:active:bg-destructive/80',
};
// sm is for dense rows, which stay dense on a phone; md and lg grow to a finger's size there.
const SIZE: Record<ButtonSize, string> = {
  sm: 'gap-1 rounded px-2 py-1 text-caption',
  md: 'gap-1.5 rounded-md px-3 py-1.5 text-caption touch:min-h-11',
  lg: 'gap-2 rounded-lg px-4 py-2 text-body touch:min-h-11',
};

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-disabled' | 'aria-busy'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  /** The action is running: clicks are ignored, but the button keeps the keyboard focus. */
  pending?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * The app's push button. `disabled` is for "cannot be used yet"; while the action runs use
 * `pending`, because disabling the focused button drops the focus to the page. Name the
 * action ("Delete branch"), not "OK".
 */
export function Button({ variant = 'secondary', size = 'md', icon, pending = false, disabled, onClick, type = 'button', className = '', children, ...rest }: ButtonProps) {
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    // preventDefault also stops a submit button, clicked or reached by Enter in a field.
    if (pending) { e.preventDefault(); e.stopPropagation(); return; }
    onClick?.(e);
  };
  return (
    <button {...rest} type={type} disabled={disabled} aria-disabled={pending || disabled || undefined} aria-busy={pending || undefined} onClick={handleClick}
      className={`inline-flex min-w-0 items-center justify-center border font-medium transition-colors aria-disabled:opacity-50 ${pending ? 'cursor-progress' : 'disabled:cursor-not-allowed'} ${SIZE[size]} ${VARIANT[variant]} ${className}`}>
      {pending ? <Loader2 aria-hidden className="h-3.5 w-3.5 flex-shrink-0 animate-spin motion-reduce:animate-none" /> : icon}
      {children}
    </button>
  );
}
