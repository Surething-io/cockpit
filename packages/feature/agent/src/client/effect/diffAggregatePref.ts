import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';

// Whether the per-call diff viewer opens on 汇总 (the turn's net diff) instead
// of the first call. Browser-wide like the open-full switch: a reading habit,
// not a per-project setting.
const KEY = 'cockpit:diff-aggregate-default';

export const loadDiffAggregateDefault = (): Effect.Effect<boolean, AppError> =>
  Effect.try({
    try: () => window.localStorage.getItem(KEY) === '1',
    catch: (cause) => new AppError({ message: 'load diff aggregate default failed', cause }),
  });

export const saveDiffAggregateDefault = (value: boolean): Effect.Effect<void, AppError> =>
  Effect.try({
    try: () => window.localStorage.setItem(KEY, value ? '1' : '0'),
    catch: (cause) => new AppError({ message: 'save diff aggregate default failed', cause }),
  });
