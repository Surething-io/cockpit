import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';

// Whether the per-call diff viewer opens taking the whole pane row instead of
// half of it. A browser-wide preference (localStorage, not per project): it is
// about how the user likes to read diffs, not about any one codebase.
const KEY = 'cockpit:diff-fullscreen-default';

export const loadDiffFullscreenDefault = (): Effect.Effect<boolean, AppError> =>
  Effect.try({
    try: () => window.localStorage.getItem(KEY) === '1',
    catch: (cause) => new AppError({ message: 'load diff fullscreen default failed', cause }),
  });

export const saveDiffFullscreenDefault = (value: boolean): Effect.Effect<void, AppError> =>
  Effect.try({
    try: () => window.localStorage.setItem(KEY, value ? '1' : '0'),
    catch: (cause) => new AppError({ message: 'save diff fullscreen default failed', cause }),
  });
