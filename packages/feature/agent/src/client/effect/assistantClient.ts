import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import type { AssistantState } from '../../shared/assistant';

export const loadAssistant = Effect.tryPromise({
  try: async () => {
    const response = await fetch('/api/assistant', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as AssistantState;
  },
  catch: (cause) => new AppError({ message: 'Cannot load the assistant session', cause }),
});

export const saveAssistantMark = (sessionId: string, cwd: string, marked: boolean) => Effect.tryPromise({
  try: async () => {
    const response = await fetch('/api/assistant', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, cwd, marked }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  },
  catch: (cause) => new AppError({ message: 'Cannot change the assistant session', cause }),
});
