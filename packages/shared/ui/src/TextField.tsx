'use client';

import { useId, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react';
import { CircleAlert } from 'lucide-react';

/** The look of a field, for a control that is not one of the two below (a menu trigger). */
export const FIELD_CLASS =
  'w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-body text-foreground transition-colors hover:border-line-4 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring read-only:bg-muted read-only:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:focus:ring-destructive touch:min-h-11';

interface FieldProps {
  label: ReactNode;
  /** Keep the label for screen readers only, where the context already says it. */
  hideLabel?: boolean;
  hint?: ReactNode;
  /** What is wrong and how to fix it. Marks the field invalid. */
  error?: ReactNode;
}

function useField({ label, hideLabel, hint, error }: FieldProps, givenId: string | undefined) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const describedBy = [error ? `${id}-error` : '', hint ? `${id}-hint` : ''].filter(Boolean).join(' ') || undefined;
  const wrap = (control: ReactNode) => (
    // relative: keeps an sr-only label from stretching the page around the field.
    <div className="relative flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-caption font-medium text-foreground'}>{label}</label>
      {control}
      {error && (
        <p id={`${id}-error`} className="flex items-start gap-1 wrap-anywhere text-caption text-red-11">
          <CircleAlert aria-hidden className="mt-px h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0">{error}</span>
        </p>
      )}
      {hint && <p id={`${id}-hint`} className="wrap-anywhere text-caption text-muted-foreground">{hint}</p>}
    </div>
  );
  return { wrap, control: { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy } };
}

type Native<T> = Omit<T, 'aria-invalid' | 'aria-describedby'>;

/** Enter submits through the surrounding <form>; do not listen for the key here. */
export function TextField({ label, hideLabel, hint, error, id, className = '', ...rest }: FieldProps & Native<InputHTMLAttributes<HTMLInputElement>> & { ref?: Ref<HTMLInputElement> }) {
  const field = useField({ label, hideLabel, hint, error }, id);
  return field.wrap(<input type="text" {...rest} {...field.control} className={`${FIELD_CLASS} ${className}`} />);
}

export function TextArea({ label, hideLabel, hint, error, id, className = '', ...rest }: FieldProps & Native<TextareaHTMLAttributes<HTMLTextAreaElement>> & { ref?: Ref<HTMLTextAreaElement> }) {
  const field = useField({ label, hideLabel, hint, error }, id);
  return field.wrap(<textarea rows={3} {...rest} {...field.control} className={`${FIELD_CLASS} resize-y ${className}`} />);
}

/** Call after a failed submit has rendered its errors: moves to the first field that has one. */
export function focusFirstInvalid(container: HTMLElement | null): void {
  container?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}
