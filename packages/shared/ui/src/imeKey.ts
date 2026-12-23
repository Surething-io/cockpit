import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/**
 * A key the input method is using, not the page: Enter takes its candidate, Escape
 * drops it, arrows move through it. Every text field that acts on such keys asks this
 * first (constraints/text-fields-leave-ime-keys-alone.test.ts).
 *
 * Safari sends the committing key just after the composition ended, so `isComposing`
 * is already false there; only the legacy key code 229 still marks it.
 */
export function isImeKey(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
}
