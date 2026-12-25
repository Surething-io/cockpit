'use client';

import type { ComponentType } from 'react';
import { useLayoutMode } from '@cockpit/shared-ui';

/**
 * A switch in a chat engine options row (plan mode, no history context, …).
 *
 * The row is one line that never wraps, shared with the model pickers. On a
 * narrow window there is no room for the labels, and a label allowed to shrink
 * there broke one character per line and spilled out of the row over the
 * transcript. So the text never wraps, and on a compact window it is dropped:
 * the icon + switch stay, the description is still on the tooltip, and the
 * label is still the control's accessible name.
 */
export function OptionToggle({
  testId,
  icon: Icon,
  label,
  description,
  checked,
  onChange,
}: {
  testId: string;
  icon: ComponentType<{ className?: string }>;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const compact = useLayoutMode() === 'compact';
  return (
    // relative: keeps the hidden input in the row; it would otherwise stretch the page around it.
    <label
      className="relative flex shrink-0 items-center gap-2 whitespace-nowrap text-xs cursor-pointer select-none"
      data-tooltip={compact ? `${label} · ${description}` : description}
    >
      <input
        type="checkbox"
        data-testid={testId}
        aria-label={label}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-muted-foreground/30 transition-colors peer-checked:bg-brand peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
      >
        <span className={`h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${checked ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
      </span>
      <span aria-hidden="true" className="flex items-center gap-1.5 text-foreground">
        <Icon className="w-3.5 h-3.5 shrink-0" />
        {!compact && label}
      </span>
    </label>
  );
}
