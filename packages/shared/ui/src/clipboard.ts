import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';

export const copyTextToClipboard = (text: string): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }

      // Tailscale IP access can use HTTP, where the Clipboard API is unavailable.
      const focused = document.activeElement;
      const field = document.createElement('textarea');
      field.value = text;
      field.readOnly = true;
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(field);
      try {
        field.select();
        if (!document.execCommand('copy')) throw new Error('Browser declined the copy command');
      } finally {
        field.remove();
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
      }
    },
    catch: (cause) => new AppError({ message: 'Failed to copy text to clipboard', cause }),
  });
